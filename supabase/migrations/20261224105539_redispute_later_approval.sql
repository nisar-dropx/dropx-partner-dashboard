-- A vendor may replace a rejection with a later approval. Keep the same
-- company lock, version check, audit trail, cycle trigger and payroll hooks.
do $migration$
declare
 fn text := pg_get_functiondef('public.nl_redispute_transition(uuid,text,text,integer,text,jsonb,uuid,text)'::regprocedure);
 gate text := $old$if not w.enabled then raise exception 'Redispute is not active for this shipment.'; end if;$old$;
 branch text := $old$if w.workflow_status = 'awaiting_review' and p_action in ('won','lost') then$old$;
 guarded text := $new$if p_details->'later_approval' = 'true'::jsonb then
   -- redispute_later_approval_v1
   if p_action is distinct from 'won' or w.enabled is distinct from false
      or w.workflow_status is distinct from 'lost' or w.followup_status is distinct from 'lost'
      or c.source_present is distinct from true or c.report is distinct from 'nl' or w.final_recorded_at is null
      or p_version is null or w.submitted_by is null or w.reviewed_by is null then
     raise exception 'Only a reviewed, rejected NL case can receive a later approval.';
   end if;
   if p_actor=w.submitted_by then raise exception 'Another authorised reviewer must record the approval.'; end if;
   if nullif(trim(p_details->>'station'),'') is null or c.station_code is distinct from trim(p_details->>'station') then
     raise exception 'Check the original station before correcting this decision.';
   end if;
   if w.outcome_on is null or nullif(p_details->>'outcome_on','') is null
      or (p_details->>'outcome_on')::date <= w.outcome_on
      or not isfinite((p_details->>'outcome_on')::date) then
     raise exception 'Enter the Amazon approval date after the recorded rejection.';
   end if;
   perform public.nl_loss_assert_period_open(p_company,p_month,p_case);
   if w.recovery_month is not null or exists (
      select 1 from public.nl_loss_recoveries r
       where r.company_id=p_company and r.month=p_month and r.case_key=p_case
   ) or exists (
      select 1 from public.nl_loss_recovery_events e
       where e.company_id=p_company and e.month=p_month and e.case_key=p_case
   ) then raise exception 'Recovery record exists. Finance must check the allocation and deductions first.'; end if;
   w.reviewed_by:=p_actor;
  elsif not w.enabled then raise exception 'Redispute is not active for this shipment.'; end if;$new$;
begin
 if position('redispute_later_approval_v1' in fn)>0 then return; end if;
 if array_length(string_to_array(fn,gate),1)<>2 or array_length(string_to_array(fn,branch),1)<>2
    or position('direct_redispute_outcome_v1' in fn)=0 or position('insert into nl_case_response_events' in fn)=0
    or position('reviewed_by=w.reviewed_by' in fn)=0 then
   raise exception 'Unexpected redispute transition. Review the installed function.';
 end if;
 fn:=replace(fn,gate,guarded);
 execute replace(fn,branch,$new$if p_details->'later_approval' = 'true'::jsonb then
    null; -- checked under lock above, use the existing final-outcome path
   els$new$||branch);
end $migration$;
revoke all on function public.nl_redispute_transition(uuid,text,text,integer,text,jsonb,uuid,text) from public,anon,authenticated;
grant execute on function public.nl_redispute_transition(uuid,text,text,integer,text,jsonb,uuid,text) to service_role;
