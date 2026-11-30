-- Bulk outcomes carry the recorded ticket ID, not a replacement ticket URL.
DO $migration$
DECLARE d text; old_text text := $old$w.tt_reference:=trim(p_details->>'tt_reference'); w.tt_url:=nullif(p_details->>'tt_url','');$old$;
BEGIN
 d:=pg_get_functiondef('public.nl_redispute_transition(uuid,text,text,integer,text,jsonb,uuid,text)'::regprocedure);
 IF position('preserve_lsc_link_on_final_outcome' in d)=0 THEN
  IF position(old_text in d)=0 THEN RAISE EXCEPTION 'Unexpected redispute transition; inspect before migrating'; END IF;
  EXECUTE replace(d,old_text,$new$w.tt_reference:=trim(p_details->>'tt_reference');
   -- preserve_lsc_link_on_final_outcome
   if p_action='tracking' then w.tt_url:=nullif(p_details->>'tt_url',''); end if;$new$);
 END IF;
END $migration$;
