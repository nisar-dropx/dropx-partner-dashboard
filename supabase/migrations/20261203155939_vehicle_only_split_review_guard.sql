-- The split-work save path has an additional source-identity guard. Apply the
-- same audit-only exception here; preserve every other save validation.
do $migration$
declare body text; before_text text; after_text text;
begin
 body:=replace(pg_get_functiondef('public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure),chr(13),'');
 before_text:='if exists(select 1 from public.payment_requests p where p.company_id=p_company and p.status in(''processing'',''processed'',''paid'') and';
 after_text:='if exists(select 1 from public.payment_requests p where p.company_id=p_company and p.status in(''processing'',''processed'',''paid'')
    and not (p.delivery_identity_confirmed is true and p.adhoc_payout_effect is not distinct from ''none'') and';
 if position(after_text in body)=0 then
  if position(before_text in body)=0 then raise exception 'Unexpected split-work payment guard definition';end if;
  execute replace(body,before_text,after_text);
 end if;
end $migration$;
