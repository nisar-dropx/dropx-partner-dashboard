-- A submitted case can be reviewed and closed in one final decision.
-- Amend only this transition, retaining all installation-specific payroll hooks.
do $migration$
declare
  fn text := pg_get_functiondef('public.nl_redispute_transition(uuid,text,text,integer,text,jsonb,uuid,text)'::regprocedure);
  previous text := $before$if w.workflow_status not in ('approved','with_vendor') then raise exception 'Approve the station evidence before recording post-dispute follow-up.'; end if;$before$;
  replacement text := $after$if w.workflow_status = 'awaiting_review' and p_action in ('won','lost') then
    -- direct_redispute_outcome_v1
    perform public.nl_loss_assert_period_open(p_company,p_month,p_case);
    if w.submitted_by is null
       or length(trim(coalesce(w.response_details->>'reason',''))) < 5
       or length(trim(coalesce(w.response_details->>'tt_reference',''))) < 3
       or length(trim(coalesce(w.response_details->>'note',''))) < 10
       or coalesce(w.response_details->>'evidence_url','') !~ '^https://[^/[:space:]]+'
       or (coalesce(w.response_details->'cctv_not_required','false'::jsonb) <> 'true'::jsonb
           and coalesce(w.response_details->>'cctv_url','') !~ '^https://[^/[:space:]]+') then
      raise exception 'Complete the station evidence before recording a final outcome.';
    end if;
    if w.submitted_by = p_actor then
      raise exception 'Another authorised reviewer must decide this response.';
    end if;
    w.reviewed_by := p_actor;
   elsif w.workflow_status is null or w.workflow_status not in ('approved','with_vendor') then
    if p_action='tracking' then raise exception 'Approve the station response before recording an LSC ticket.'; end if;
    raise exception 'A submitted station response is required for a final outcome.';
   end if;$after$;
begin
  if position('direct_redispute_outcome_v1' in fn) > 0 then return; end if;
  if position(previous in fn) = 0 or array_length(string_to_array(fn,previous),1) <> 2
    or position('reviewed_by=w.reviewed_by' in fn) = 0
    or position('insert into nl_case_response_events' in fn) = 0 then
    raise exception 'Unexpected redispute function definition. Review the installed transition.';
  end if;
  execute replace(fn,previous,replacement);
end $migration$;

revoke all on function public.nl_redispute_transition(uuid,text,text,integer,text,jsonb,uuid,text) from public, anon, authenticated;
grant execute on function public.nl_redispute_transition(uuid,text,text,integer,text,jsonb,uuid,text) to service_role;
