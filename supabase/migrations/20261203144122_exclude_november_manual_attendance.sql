begin;
create table if not exists public.workforce_manual_attendance_exclusions (
 company_id uuid not null, period_start date not null, period_end date not null,
 reason text not null, created_at timestamptz not null default now(),
 primary key(company_id,period_start), check(period_end>=period_start)
);
alter table public.workforce_manual_attendance_exclusions enable row level security;
revoke all on public.workforce_manual_attendance_exclusions from public,anon,authenticated;
grant select,insert,update,delete on public.workforce_manual_attendance_exclusions to service_role;
create or replace function public.workforce_manual_attendance_allowed(p_company uuid,p_date date)
returns boolean language sql stable set search_path='' as $$
 select not exists(select 1 from public.workforce_manual_attendance_exclusions e
 where e.company_id=p_company and p_date between e.period_start and e.period_end)
$$;
revoke all on function public.workforce_manual_attendance_allowed(uuid,date) from public,anon,authenticated;
grant execute on function public.workforce_manual_attendance_allowed(uuid,date) to service_role;

-- Requested November policy. Originals stay available in upload history.
insert into public.workforce_manual_attendance_exclusions(company_id,period_start,period_end,reason)
values('43866344-b550-4e8a-9a2d-9d23f3d8a997','2026-11-01','2026-11-30',
 'User instruction on 3 December 2026: ignore all uploaded/manual attendance for November; preserve biometric evidence and worked-ID review decisions.')
on conflict(company_id,period_start) do nothing;

-- An undated total spanning an excluded month cannot be apportioned truthfully.
-- Existing November inputs were checked to be entirely within November.
do $$ begin
 if exists(select 1 from public.workforce_payout_attendance_values a
 join public.workforce_manual_attendance_exclusions e on e.company_id=a.company_id
 and a.effective_from<=e.period_end and a.effective_to>=e.period_start
 where a.effective_from<e.period_start or a.effective_to>e.period_end)
 then raise exception 'Split cross-month attendance totals before enabling a month exclusion.';end if;
end $$;

create or replace function public.guard_manual_attendance_exclusion_boundary()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from public.workforce_manual_attendance_exclusions e
 where e.company_id=new.company_id and new.effective_from<=e.period_end and new.effective_to>=e.period_start
 and (new.effective_from<e.period_start or new.effective_to>e.period_end))
 then raise exception 'November manual attendance is excluded. Split the upload at month boundaries so other months stay unchanged.';end if;
 return new;
end $$;
revoke all on function public.guard_manual_attendance_exclusion_boundary() from public,anon,authenticated;
drop trigger if exists manual_attendance_exclusion_boundary on public.workforce_payout_attendance_values;
create trigger manual_attendance_exclusion_boundary before insert or update on public.workforce_payout_attendance_values
for each row execute function public.guard_manual_attendance_exclusion_boundary();

do $migration$
declare body text; fn regprocedure;
begin
 foreach fn in array array[
 'public.worked_id_attendance_adjustments(uuid,uuid,date,text)'::regprocedure,
 'public.worked_id_validate_absent_owner(uuid,uuid,date)'::regprocedure,
 'public.assign_worked_id_performer(uuid,uuid,uuid,uuid,date,integer,text,jsonb)'::regprocedure
 ] loop
  body:=pg_get_functiondef(fn);
  if position('workforce_manual_attendance_allowed' in body)=0 then
   if position('worked_id_attendance_adjustments' in body)>0 then
    body:=replace(body,'if p_decision not in', 'if not public.workforce_manual_attendance_allowed(p_company,p_date) then return ''[]''::jsonb;end if; if p_decision not in');
    body:=replace(body,'for a in select * from public.workforce_payout_attendance_values where company_id=p_company and workforce_id=p_worker',
     'for a in select * from public.workforce_payout_attendance_values where company_id=p_company and workforce_id=p_worker and public.workforce_manual_attendance_allowed(p_company,p_date)');
   else
    body:=replace(body,'a.company_id=p_company and a.workforce_id=p_worker and',
     'a.company_id=p_company and a.workforce_id=p_worker and public.workforce_manual_attendance_allowed(p_company,p_date) and');
   end if;
   if position('workforce_manual_attendance_allowed' in body)=0 then raise exception 'Attendance guard changed: %',fn;end if;
   execute body;
  end if;
 end loop;
 body:=pg_get_viewdef('public.workforce_reviewed_attendance_values'::regclass,true);
 if position('workforce_manual_attendance_allowed' in body)=0 then
  body:=regexp_replace(body,';\s*$','');
  execute 'create or replace view public.workforce_reviewed_attendance_values with(security_invoker=true) as '||body||
   ' where public.workforce_manual_attendance_allowed(a.company_id,a.effective_from)';
 end if;
 body:=pg_get_viewdef('public.workforce_reviewed_attendance_overrides'::regclass,true);
 if position('workforce_manual_attendance_allowed' in body)=0 then
  body:=regexp_replace(body,';\s*$','');
  execute 'create or replace view public.workforce_reviewed_attendance_overrides with(security_invoker=true) as '||body||
   ' where public.workforce_manual_attendance_allowed(a.company_id,a.work_date)';
 end if;
end $migration$;
revoke all on public.workforce_reviewed_attendance_values,public.workforce_reviewed_attendance_overrides from public,anon,authenticated;
grant select on public.workforce_reviewed_attendance_values,public.workforce_reviewed_attendance_overrides to service_role;

-- Invalidate open November calculations. Finalized bank/payroll records stay locked.
do $$ declare c uuid:='43866344-b550-4e8a-9a2d-9d23f3d8a997';w uuid;begin
 if exists(select 1 from public.workforce_payout_attendance_values where company_id=c and effective_from='2026-11-01') then
  perform public.workforce_bump_payout_period_dependency_revision(c,'2026-11-01');
  for w in select distinct workforce_id from public.workforce_payout_attendance_values
   where company_id=c and effective_from>='2026-11-01' and effective_to<='2026-11-30'
  loop
   begin
    perform public.worked_id_check_open(c,w,'2026-11-01');
    perform public.refresh_worked_id_month(c,w,'2026-11-01',null);
   exception when sqlstate 'P0001' then
    if sqlerrm not like 'Mapping locked%' and sqlerrm not like 'This month has an approved, paid or bank-processing payout%' then raise;end if;
   end;
  end loop;
 end if;
end $$;
commit;
