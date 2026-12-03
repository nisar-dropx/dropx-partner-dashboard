-- Reuse the existing published mapping lock/unlock lifecycle for Worked ID edits.
create or replace function public.worked_id_mapping_locks(p_company uuid,p_workers uuid[],p_from date,p_to date)
returns table(workforce_id uuid,from_date date,to_date date,reason text)
language sql stable set search_path='' as $$
 with people as (select distinct unnest(p_workers) id),
 revisions as materialized (
   select w.id,r.* from people w cross join lateral public.workforce_payout_mapping_revision_state(p_company,w.id) r
 )
 select distinct p.workforce_id,p.period_start,p.period_end,
   case when p.notification_status='sending' then 'Payout notification is sending. Retry when delivery finishes.'
     else 'Mapping locked for this payout month. Unlock the ID and month in Workforce Payouts before updating.' end
 from public.workforce_payout_publications p join people w on w.id=p.workforce_id
 where p.company_id=p_company and p.publication_kind='worksheet'
   and p.period_start<=p_to and p.period_end>=p_from
   and (p.notification_status='sending' or not exists (
     select 1 from revisions r where r.id=p.workforce_id and r.period_start=p.period_start
       and r.period_end=p.period_end and r.revision_pending
   ));
$$;
revoke all on function public.worked_id_mapping_locks(uuid,uuid[],date,date) from public,anon,authenticated;
grant execute on function public.worked_id_mapping_locks(uuid,uuid[],date,date) to service_role;

-- All save, reopen and sharing paths already call this guard for every affected
-- associate under the company allocation lock. Retain the existing payment guards.
do $migration$
declare body text;
begin
 body:=pg_get_functiondef('public.worked_id_check_open(uuid,uuid,date)'::regprocedure);
 if position('-- Worked ID mapping lock' in body)=0 then
   body:=regexp_replace(body,'begin\s',E'begin\n -- Worked ID mapping lock\n if exists(select 1 from public.worked_id_mapping_locks(p_company,array[p_worker],date_trunc(''month'',p_date)::date,(date_trunc(''month'',p_date)+interval ''1 month - 1 day'')::date)) then\n raise exception ''Mapping locked for this payout month. Unlock the ID and month in Workforce Payouts before updating.'';\n end if;\n','i');
   if position('-- Worked ID mapping lock' in body)=0 then raise exception 'Worked ID guard definition changed';end if;
   execute body;
 end if;
end $migration$;
