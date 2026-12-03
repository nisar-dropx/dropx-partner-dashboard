-- A confirmed separate-DA vehicle expense records delivery identity for audit
-- only. It must not lock normal DA attendance. Keep every saved payment choice,
-- actual bank/payroll lock and legacy ad hoc protection unchanged.
do $migration$
declare body text; before_text text; after_text text;
begin
 body:=replace(pg_get_functiondef('public.daily_id_usage_locks(uuid,date,date)'::regprocedure),chr(13),'');
 before_text:='and coalesce(p.delivery_work_date,p.adhoc_work_date) between p_from and p_to;';
 after_text:='and coalesce(p.delivery_work_date,p.adhoc_work_date) between p_from and p_to
 and not (p.delivery_identity_confirmed is true and p.adhoc_payout_effect is not distinct from ''none'');';
 if position(after_text in body)=0 then
  if position(before_text in body)=0 then raise exception 'Unexpected daily ID lock definition';end if;
  execute replace(body,before_text,after_text);
 end if;
 body:=replace(pg_get_functiondef('public.guard_worked_id_adhoc_payment()'::regprocedure),chr(13),'');
 before_text:=' perform public.lock_workforce_payment_allocation_company(new.company_id);';
 after_text:=' if new.delivery_identity_confirmed is true and new.adhoc_payout_effect is not distinct from ''none'' then return new;end if;
 perform public.lock_workforce_payment_allocation_company(new.company_id);';
 if position(after_text in body)=0 then
  if position(before_text in body)=0 then raise exception 'Unexpected worked ID payment guard definition';end if;
  execute replace(body,before_text,after_text);
 end if;
end $migration$;

revoke all on function public.daily_id_usage_locks(uuid,date,date),public.guard_worked_id_adhoc_payment() from public,anon,authenticated;
grant execute on function public.daily_id_usage_locks(uuid,date,date) to service_role;
