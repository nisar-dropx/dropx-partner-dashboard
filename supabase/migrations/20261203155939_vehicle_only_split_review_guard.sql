-- The split-work save path has an additional source-identity guard. Apply the
-- same audit-only exception here; preserve every other save validation.
do $migration$
declare body text; before_text text; after_text text;
begin
 body:=replace(pg_get_functiondef('public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure),chr(13),'');
 before_text:='p.status in(''processing'',''processed'',''paid'')';
 after_text:='p.status in(''processing'',''processed'',''paid'') and not (p.delivery_identity_confirmed is true and p.adhoc_payout_effect is not distinct from ''none'')';
 if position(lower(after_text) in lower(body))=0 then
  if position(lower(before_text) in lower(body))=0 then raise exception 'Unexpected split-work payment guard definition';end if;
  body:=regexp_replace(body,'p\.status in\(''processing'',''processed'',''paid''\)',after_text,'i');
  if position(lower(after_text) in lower(body))=0 then raise exception 'Unable to update split-work payment guard definition';end if;
  execute body;
 end if;
end $migration$;
