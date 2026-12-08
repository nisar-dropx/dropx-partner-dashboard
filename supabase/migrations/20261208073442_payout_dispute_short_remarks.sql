begin;
-- Keep notes required and their 1,000-character maximum. Only remove the
-- arbitrary minimum length, preserving review stages, roles and audit events.
do $migration$
declare target record; definition text; patched text; seen integer := 0;
begin
 for target in select oid,proname from pg_proc where pronamespace='public'::regnamespace
   and proname in ('workforce_dispute_transition_v2','workforce_dispute_transition_v3','workforce_queue_dispute_application')
 loop
  seen := seen + 1;
  definition := pg_get_functiondef(target.oid);
  patched := regexp_replace(definition, 'length\(v_note\) < (5|10)', 'length(v_note) < 1', 'g');
  patched := regexp_replace(patched, 'length\(coalesce\(note,''''\)\) not between (5|10) and 1000',
    'length(btrim(coalesce(note,''''))) not between 1 and 1000', 'g');
  patched := replace(patched, 'length(trim(coalesce(p_balance->>''reason'',''''))) not between 10 and 1000',
    'length(trim(coalesce(p_balance->>''reason'',''''))) not between 1 and 1000');
  patched := regexp_replace(patched, ' \(at least (5|10) characters\)', '', 'g');
  patched := replace(patched, 'Give a clear rejection reason of at least 10 characters.', 'Enter a rejection reason (up to 1,000 characters).');
  if patched <> definition then execute patched; end if;
 end loop;
 if seen <> 3 then raise exception 'Expected the three payout dispute review functions'; end if;
end $migration$;
notify pgrst,'reload schema';
commit;
