begin;
set local lock_timeout='5s';
alter table public.workforce_payout_attendance_values drop constraint if exists workforce_payout_attendance_values_exact_period_unique;
alter table public.workforce_payout_attendance_values drop constraint if exists workforce_payout_attendance_values_no_overlap;
alter table public.workforce_payout_attendance_values add constraint workforce_payout_attendance_values_exact_period_unique
 unique nulls not distinct(company_id,workforce_id,station_id,effective_from,effective_to);
alter table public.workforce_payout_attendance_values add constraint workforce_payout_attendance_values_no_overlap
 exclude using gist(company_id with =,workforce_id with =,(coalesce(station_id,'00000000-0000-0000-0000-000000000000'::uuid)) with =,daterange(effective_from,effective_to,'[]') with &&);
do $migration$
declare definition text; target regprocedure; before_text text;
begin
 target:='public.workforce_apply_payout_import_without_publication_refresh(uuid,date,date,text,text,jsonb,uuid,uuid[])'::regprocedure;
 definition:=replace(pg_get_functiondef(target),chr(13),'');
 if position('attendance-location-scope-v1' in definition)=0 then
  if position('on conflict (company_id, workforce_id, effective_from, effective_to)' in definition)=0 then raise exception 'Unexpected attendance import definition';end if;
  definition:=replace(definition,'and existing.workforce_id = v_workforce_id','and existing.workforce_id = v_workforce_id and existing.station_id is not distinct from v_station_id');
  definition:=replace(definition,'on conflict (company_id, workforce_id, effective_from, effective_to)','on conflict (company_id, workforce_id, station_id, effective_from, effective_to)');
  before_text:=E'and workforce_id = v_workforce_id\n        and effective_from = v_from';
  if position(before_text in definition)=0 then raise exception 'Attendance clear anchor missing';end if;
  definition:=replace(definition,before_text,E'and workforce_id = v_workforce_id and station_id is not distinct from v_station_id\n        and effective_from = v_from');
  definition:=replace(definition,E'begin\n',E'begin\n -- attendance-location-scope-v1\n');
  execute definition;
 end if;
end $migration$;
notify pgrst,'reload schema';
commit;
