begin;
set local lock_timeout='5s';
-- Direct acceptance is a terminal review decision, not a verified payroll correction.
alter table public.workforce_payout_disputes drop constraint if exists workforce_payout_disputes_status_check;
alter table public.workforce_payout_disputes add constraint workforce_payout_disputes_status_check
 check(status in ('open','in_review','pending_final_approval','approved_for_processing','processing','processing_blocked','resolved','rejected','approved'));
do $migration$
declare definition text; anchor text := '  if p_action=''return_review''';
begin
 definition := pg_get_functiondef('public.workforce_dispute_transition_v3(uuid,uuid,uuid,text,uuid[],text,integer,uuid[],jsonb)'::regprocedure);
 if position('direct-review-approval-v1' in definition)=0 then
  if position(anchor in definition)=0 or position('d.version<>p_expected_version' in definition)=0 then
   raise exception 'Unexpected dispute review transition definition';
  end if;
  definition := replace(definition,anchor,$branch$  -- direct-review-approval-v1
  if p_action='approve' then
    stage:=case when d.status='open' then 'initial' when d.status in ('in_review','pending_final_approval') then 'final' end;
    if stage is null then raise exception 'Only disputes waiting for review can be approved directly.'; end if;
    select r.role_id into role_id from public.workforce_payout_dispute_route_roles(
      p_company,jsonb_build_array(jsonb_build_object('dispute_id',d.id,'stage',stage))
    ) r;
    if p_actor is null or (not coalesce(role_id=any(p_actor_role_ids),false)
      and not public.workforce_dispute_manager_can_review(p_company,p_actor,p_actor_role_ids,d.station_id))
    then raise exception 'Only the assigned reviewer can approve this dispute.'; end if;
    if stage='final' and p_actor=coalesce(d.initial_reviewed_by,d.proposed_by)
    then raise exception 'A different final reviewer must decide.'; end if;
    if exists(select 1 from public.workforce_dispute_application_jobs j where j.dispute_id=d.id and j.applied_at is not null)
    then raise exception 'A source correction has already been applied. Verify it through processing.'; end if;
    note:=coalesce(nullif(btrim(note),''),'Approved directly.');
    if length(note)>1000 then raise exception 'Approval note must be at most 1,000 characters.'; end if;
    update public.workforce_payout_disputes set status='approved',resolution=note,resolved_by=p_actor,resolved_at=now(),
      approved_by_name=p_actor_name,
      initial_reviewed_by=case when stage='initial' then p_actor else initial_reviewed_by end,
      initial_reviewed_by_name=case when stage='initial' then p_actor_name else initial_reviewed_by_name end,
      initial_reviewed_at=case when stage='initial' then now() else initial_reviewed_at end,
      final_approved_by=case when stage='final' then p_actor else final_approved_by end,
      final_approved_by_name=case when stage='final' then p_actor_name else final_approved_by_name end,
      final_approved_at=case when stage='final' then now() else final_approved_at end,
      version=version+1,updated_at=now() where id=d.id returning * into saved;
    insert into public.workforce_payout_dispute_events(company_id,dispute_id,actor_id,actor_name,portal,message,event_type,from_status,to_status,metadata,dispute_version)
    values(p_company,d.id,p_actor,p_actor_name,coalesce(p_payload->>'portal','workforce'),note,'approve',d.status,'approved',
      jsonb_build_object('review_stage',stage,'immediate',true,'payout_changed',false),saved.version);
    return saved;
  end if;

$branch$ || anchor);
  execute definition;
 end if;
end $migration$;
notify pgrst,'reload schema';
commit;
