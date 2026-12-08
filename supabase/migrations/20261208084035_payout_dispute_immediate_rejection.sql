begin;
set local lock_timeout='5s';
-- Audit messages must accept the same nonblank short remarks as review forms.
alter table public.workforce_payout_dispute_events drop constraint if exists workforce_payout_dispute_events_message_check;
alter table public.workforce_payout_dispute_events add constraint workforce_payout_dispute_events_message_check
 check(length(btrim(message)) between 1 and 2000);
-- A reviewer can now reject their assigned review-stage dispute outright.
-- Correction approval and processing retain their existing independent review.
do $migration$
declare definition text; anchor text := '  if p_action=''return_review''';
begin
 definition := pg_get_functiondef('public.workforce_dispute_transition_v3(uuid,uuid,uuid,text,uuid[],text,integer,uuid[],jsonb)'::regprocedure);
 if position('immediate-review-rejection-v1' in definition) = 0 then
  if position(anchor in definition)=0 or position('d.version<>p_expected_version' in definition)=0 then
   raise exception 'Unexpected dispute review transition definition';
  end if;
  definition := replace(definition,anchor,$branch$  -- immediate-review-rejection-v1
  if p_action='reject' then
    stage:=case when d.status='open' then 'initial' when d.status in ('in_review','pending_final_approval') then 'final' end;
    if stage is null then raise exception 'Only disputes waiting for review can be rejected.'; end if;
    select r.role_id into role_id from public.workforce_payout_dispute_route_roles(
      p_company,jsonb_build_array(jsonb_build_object('dispute_id',d.id,'stage',stage))
    ) r;
    if p_actor is null or (not coalesce(role_id=any(p_actor_role_ids),false)
      and not public.workforce_dispute_manager_can_review(p_company,p_actor,p_actor_role_ids,d.station_id))
    then raise exception 'Only the assigned reviewer can reject this dispute.'; end if;
    if stage='final' and p_actor=coalesce(d.initial_reviewed_by,d.proposed_by)
    then raise exception 'A different final reviewer must decide.'; end if;
    if exists(select 1 from public.workforce_dispute_application_jobs j where j.dispute_id=d.id and j.applied_at is not null)
    then raise exception 'A source correction has already been applied. Verify it through processing.'; end if;
    if length(coalesce(note,'')) not between 1 and 1000 then raise exception 'Enter a rejection reason (up to 1,000 characters).'; end if;
    update public.workforce_payout_disputes set status='rejected',resolution=note,resolved_by=p_actor,resolved_at=now(),
      approved_by_name=p_actor_name,
      initial_reviewed_by=case when stage='initial' then p_actor else initial_reviewed_by end,
      initial_reviewed_by_name=case when stage='initial' then p_actor_name else initial_reviewed_by_name end,
      initial_reviewed_at=case when stage='initial' then now() else initial_reviewed_at end,
      final_approved_by=case when stage='final' then p_actor else final_approved_by end,
      final_approved_by_name=case when stage='final' then p_actor_name else final_approved_by_name end,
      final_approved_at=case when stage='final' then now() else final_approved_at end,
      version=version+1,updated_at=now() where id=d.id returning * into saved;
    insert into public.workforce_payout_dispute_events(company_id,dispute_id,actor_id,actor_name,portal,message,event_type,from_status,to_status,metadata,dispute_version)
    values(p_company,d.id,p_actor,p_actor_name,coalesce(p_payload->>'portal','workforce'),note,'reject',d.status,'rejected',jsonb_build_object('review_stage',stage,'immediate',true),saved.version);
    return saved;
  end if;

$branch$ || anchor);
  execute definition;
 end if;
end $migration$;
notify pgrst,'reload schema';
commit;
