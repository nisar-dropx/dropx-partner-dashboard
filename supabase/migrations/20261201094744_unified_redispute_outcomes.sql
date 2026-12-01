-- Find the latest common eligible payroll for the unpaid allocations only.
CREATE OR REPLACE FUNCTION public.nl_redispute_recovery_target(p_company uuid,p_month text,p_case text)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $fn$
 WITH unpaid AS MATERIALIZED (
  SELECT DISTINCT a->>'ref' ref,r.deduction_month floor_month
  FROM public.nl_loss_recoveries r
  CROSS JOIN LATERAL jsonb_array_elements(r.allocations) a
  WHERE r.company_id=p_company AND r.month=p_month AND r.case_key=p_case
   AND NOT r.is_deleted AND r.approval_status='approved' AND r.deduction_timing<>'none'
   AND r.deduction_month IS NOT NULL
   AND EXISTS(SELECT 1 FROM public.nl_recovery_alloc_keys(r.month,r.case_key,a) k
    WHERE public.nl_recovery_line_applied(p_company,k.recovery_key,null,null,true) IS NULL
     AND public.nl_dispute_recovery_amount(p_company,k.recovery_key,k.amount)>0)
 ), windows AS MATERIALIZED (
  SELECT w.* FROM public.loss_recovery_payroll_windows(p_company,array(SELECT ref FROM unpaid)) w
  JOIN unpaid u ON u.ref=w.employee_ref
  WHERE w.salary_month>=u.floor_month
   AND w.salary_month<=to_char(now() AT TIME ZONE 'Asia/Kolkata','YYYY-MM')
   AND w.payroll_open AND NOT w.processing AND (w.payable IS NULL OR w.payable>0)
 )
 SELECT max(salary_month) FROM (
  SELECT salary_month FROM windows GROUP BY salary_month
  HAVING count(DISTINCT employee_ref)=(SELECT count(DISTINCT ref) FROM unpaid)
 ) eligible;
$fn$;
REVOKE ALL ON FUNCTION public.nl_redispute_recovery_target(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nl_redispute_recovery_target(uuid,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.nl_redispute_pending_targets(p_company uuid)
RETURNS TABLE(month text,case_key text,recovery_month text)
LANGUAGE sql STABLE SET search_path TO 'public' AS $fn$
 SELECT w.month,w.case_key,public.nl_redispute_recovery_target(w.company_id,w.month,w.case_key)
 FROM public.nl_case_response_windows w
 WHERE w.company_id=p_company AND w.workflow_status='lost' AND NOT w.enabled AND w.recovery_month IS NULL;
$fn$;
REVOKE ALL ON FUNCTION public.nl_redispute_pending_targets(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nl_redispute_pending_targets(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.nl_redispute_transition(p_company uuid, p_month text, p_case text, p_version integer, p_action text, p_details jsonb, p_actor uuid, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare w nl_case_response_windows; c nl_loss_month_cases; note text:=trim(coalesce(p_details->>'note','')); before_state jsonb; target text;
begin
 -- Existing approved tickets may receive late vendor outcomes after period closure.
 -- Activation, evidence, allocation and historical payroll edits remain locked.
 if p_action not in ('tracking','won','lost') then
  perform public.nl_loss_assert_period_open(p_company,p_month,p_case);
 end if;
 if p_actor is null or nullif(trim(p_name),'') is null then raise exception 'An authenticated actor is required.'; end if;
 if p_action not in ('activate','response','approve','return','tracking','won','lost','revoke') then raise exception 'Unknown redispute action.'; end if;
 perform pg_advisory_xact_lock(hashtextextended('nl-recovery:'||p_company::text,0));
 select * into strict c from nl_loss_month_cases where company_id=p_company and month=p_month and case_key=p_case for update;
 -- PID revoke after source change
 if p_action not in ('revoke','won') and (not nl_case_recoverable(p_company,c.report,c.source_status) or (c.report='slp' and c.final_seen_at is null)) then raise exception 'Only final recoverable shipments can enter redispute.'; end if;
 insert into nl_case_response_windows(company_id,month,case_key) values(p_company,p_month,p_case) on conflict do nothing;
 select * into strict w from nl_case_response_windows where company_id=p_company and month=p_month and case_key=p_case for update;
 if w.version<>p_version then raise exception 'This shipment changed. Reload before continuing.'; end if;
 before_state:=to_jsonb(w);
 if p_action='activate' then
  if w.enabled then raise exception 'Redispute is already active for this shipment.'; end if;
  w.enabled:=true; w.workflow_status:='awaiting_station'; w.activated_by:=p_actor; w.submitted_by:=null; w.reviewed_by:=null; w.response_details:='{}'; w.followup_status:='preparing'; w.tt_reference:=null; w.tt_url:=null; w.followup_on:=null; w.recovery_month:=null; w.final_note:=null; w.outcome_on:=null; w.final_recorded_at:=null;
  note:=coalesce(nullif(note,''),'Redispute enabled. Station evidence required.');
 else
  if not w.enabled then raise exception 'Redispute is not active for this shipment.'; end if;
  if length(note)<10 or length(note)>4000 then raise exception 'Add a clear update (10–4000 characters).'; end if;
  if p_action='response' then
   if w.workflow_status not in ('awaiting_station','returned','legacy') then raise exception 'This response is already awaiting review or approved.'; end if;
   if length(trim(coalesce(p_details->>'reason','')))<5 or length(trim(coalesce(p_details->>'tt_reference','')))<3 then raise exception 'Add the redispute reason and ticket reference.'; end if;
   if coalesce(p_details->>'evidence_url','') !~ '^https://' or length(p_details->>'evidence_url')>2000 then raise exception 'Add an HTTPS footage/evidence link.'; end if;
   w.response_details:=p_details; w.submitted_by:=p_actor; w.reviewed_by:=null; w.workflow_status:='awaiting_review'; w.tt_reference:=null; w.tt_url:=null;
  elsif p_action in ('approve','return') then
   if w.workflow_status<>'awaiting_review' then raise exception 'A station response must be submitted first.'; end if;
   if w.submitted_by=p_actor then raise exception 'Another authorised reviewer must decide this response.'; end if;
   w.tt_reference:=null; w.tt_url:=null;
   w.reviewed_by:=p_actor; w.workflow_status:=case p_action when 'approve' then 'approved' else 'returned' end;
  elsif p_action in ('tracking','won','lost') then
   if w.workflow_status not in ('approved','with_vendor') then raise exception 'Approve the station evidence before recording post-dispute follow-up.'; end if;
   
   if p_action='tracking' and (length(trim(coalesce(p_details->>'tt_reference','')))<3 or length(trim(p_details->>'tt_reference'))>160) then raise exception 'Enter the LSC ticket ID (3–160 characters).'; end if;
   if p_action in ('won','lost') and nullif(trim(p_details->>'tt_reference'),'') is not null and trim(p_details->>'tt_reference') is distinct from w.tt_reference then raise exception 'Use the recorded LSC ticket ID for its final outcome.'; end if;
   if coalesce(p_details->>'tt_url','')<>'' and (p_details->>'tt_url' !~ '^https://' or length(p_details->>'tt_url')>2000) then raise exception 'Use an HTTPS ticket link.'; end if;
   if p_action='tracking' then w.tt_reference:=trim(p_details->>'tt_reference'); end if;
   -- preserve_lsc_link_on_final_outcome
   if p_action='tracking' then w.tt_url:=nullif(p_details->>'tt_url',''); end if;
   if p_action='tracking' then
    w.workflow_status:='with_vendor'; w.followup_status:='with_vendor'; w.followup_on:=(p_details->>'followup_on')::date;
    if w.followup_on is null then raise exception 'Set the next follow-up date.'; end if;
   else
    w.workflow_status:=p_action; w.followup_status:=p_action; w.enabled:=false; w.followup_on:=null; w.recovery_month:=null;
    w.final_note:=note; w.outcome_on:=coalesce(nullif(p_details->>'outcome_on','')::date,(now() at time zone 'Asia/Kolkata')::date); w.final_recorded_at:=now();
    if w.outcome_on>(now() at time zone 'Asia/Kolkata')::date then raise exception 'The final response date cannot be in the future.'; end if;
    if p_action='lost' then
     -- The final decision remains saved if payroll/allocation is not yet eligible.
     target:=public.nl_redispute_recovery_target(p_company,p_month,p_case);
     w.recovery_month:=target;
    end if;
   end if;
  elsif p_action='revoke' then
   w.enabled:=false; w.workflow_status:='cancelled'; w.followup_status:='closed';
  end if;
 end if;
 update nl_case_response_windows set final_note=w.final_note,outcome_on=w.outcome_on,final_recorded_at=w.final_recorded_at,enabled=w.enabled,workflow_status=w.workflow_status,activated_by=w.activated_by,submitted_by=w.submitted_by,reviewed_by=w.reviewed_by,response_details=w.response_details,tt_reference=w.tt_reference,tt_url=w.tt_url,followup_status=w.followup_status,followup_on=w.followup_on,recovery_month=w.recovery_month,version=version+1,updated_by=p_actor,updated_by_name=p_name,updated_at=now() where company_id=p_company and month=p_month and case_key=p_case returning * into w;
 insert into nl_case_response_events(company_id,month,case_key,action,note,evidence_url,actor_id,actor_name,tracking) values(p_company,p_month,p_case,p_action,note,nullif(p_details->>'evidence_url',''),p_actor,p_name,jsonb_build_object('before',before_state,'after',to_jsonb(w),'details',p_details));
 -- Invalidate cached draft payouts; confirmed deductions are immutable and stay visible.
 perform workforce_bump_payout_period_dependency_revision(p_company,(date_trunc('month',now() at time zone 'Asia/Kolkata')-interval '1 month')::date);
 perform workforce_bump_payout_period_dependency_revision(p_company,date_trunc('month',now() at time zone 'Asia/Kolkata')::date);
 perform workforce_bump_payout_period_dependency_revision(p_company,(date_trunc('month',now())+interval '1 month')::date);
 if w.recovery_month is not null then perform workforce_bump_payout_period_dependency_revision(p_company,to_date(w.recovery_month,'YYYY-MM')); end if;
 
 -- Refresh every original allocation payroll, including open prior-month salaries.
 perform public.nl_recovery_bump_payout_months(p_company, array(
  select distinct payroll_month from (
   select r.deduction_month payroll_month from public.nl_loss_recoveries r
    where r.company_id=p_company and r.month=p_month and r.case_key=p_case and not r.is_deleted
   union all
   select coalesce(nullif(a->>'salary_month',''),r.deduction_month) from public.nl_loss_recoveries r
    cross join lateral jsonb_array_elements(r.allocations) a
    where r.company_id=p_company and r.month=p_month and r.case_key=p_case and not r.is_deleted
   union all select before_state->>'recovery_month'
   union all select w.recovery_month
  ) months where payroll_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
 ));
 return to_jsonb(w);
end $function$;
REVOKE ALL ON FUNCTION public.nl_redispute_transition(uuid,text,text,integer,text,jsonb,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nl_redispute_transition(uuid,text,text,integer,text,jsonb,uuid,text) TO service_role;
-- Resolve pending outcomes when payroll becomes available; preserve every recovery key.
DO $migration$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('public.nl_loss_recovery_due(uuid,text,text,uuid)'::regprocedure);
 IF position('unified_redispute_pending_payroll' in d)=0 THEN
  IF position('select rw.recovery_month from public.nl_case_response_windows rw' in d)=0 THEN
   RAISE EXCEPTION 'Unexpected recovery due definition';
  END IF;
  d:=replace(d,'select rw.recovery_month from public.nl_case_response_windows rw',
   'select coalesce(rw.recovery_month,case when rw.workflow_status=''lost'' then public.nl_redispute_recovery_target(rw.company_id,rw.month,rw.case_key) end) from public.nl_case_response_windows rw');
  d:=replace(d,'-- Redispute payroll gate', $gate$
   -- unified_redispute_pending_payroll
   and not exists(select 1 from public.nl_case_response_windows rw
    where rw.company_id=r.company_id and rw.month=r.month and rw.case_key=r.case_key
     and rw.workflow_status='lost' and rw.recovery_month is null
     and coalesce(public.nl_redispute_recovery_target(rw.company_id,rw.month,rw.case_key),'9999-12')>p_salary_month)
   -- Redispute payroll gate$gate$);
  EXECUTE d;
 END IF;
END $migration$;
