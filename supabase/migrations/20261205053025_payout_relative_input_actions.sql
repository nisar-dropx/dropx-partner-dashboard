begin;
create table if not exists public.workforce_payout_input_action_events (
 company_id uuid not null references public.companies(id),
 batch_id uuid not null references public.workforce_payout_import_batches(id),
 row_number integer not null,
 actor_user_id uuid not null,
 action text not null check(action in ('ADDITION','REDUCTION')),
 previous_value numeric(18,4) not null check(previous_value>=0),
 entered_value numeric(18,4) not null check(entered_value>=0),
 resulting_value numeric(18,4) not null check(resulting_value>=0),
 created_at timestamptz not null default now(),
 primary key(company_id,batch_id,row_number)
);
alter table public.workforce_payout_input_action_events enable row level security;
revoke all on public.workforce_payout_input_action_events from public,anon,authenticated,service_role;
grant select,insert on public.workforce_payout_input_action_events to service_role;

create or replace function public.workforce_apply_relative_payout_import(
 p_company_id uuid,p_effective_from date,p_effective_to date,p_file_name text,p_file_sha256 text,
 p_rows jsonb,p_actor_user_id uuid,p_allowed_location_ids uuid[],p_expected_hash text
) returns uuid language plpgsql security invoker set search_path='' as $$
declare r jsonb; batch uuid; prior numeric; delta numeric; result numeric; action text;
begin
 if p_company_id is null or p_actor_user_id is null or p_rows is null or jsonb_typeof(p_rows)<>'array'
  or jsonb_array_length(p_rows) not between 1 and 10000 then raise exception 'Choose 1–10000 payout input lines.';end if;
 perform public.lock_workforce_payment_allocation_company(p_company_id);
 if p_expected_hash is null or p_expected_hash is distinct from public.workforce_advance_recovery_snapshot_hash(p_company_id,p_effective_from,p_effective_to)
 then raise exception 'Payout inputs changed after validation. Preview again before applying Addition or Reduction.';end if;
 for r in select value from jsonb_array_elements(p_rows) loop
  action:=r->>'requested_action';
  if action is null then continue;end if;
  if action not in ('ADDITION','REDUCTION') or r->>'action' is distinct from 'UPSERT' then raise exception 'Invalid relative payout action.';end if;
  prior:=(r->>'previous_value')::numeric;delta:=(r->>'entered_value')::numeric;result:=(r->>'numeric_value')::numeric;
  if prior is null or delta is null or result is null or prior<0 or delta<0 or result<0
   or result<>round(prior+case when action='REDUCTION' then -delta else delta end,4)
  then raise exception 'Invalid before/after value for row %.',r->>'row_number';end if;
  if r->>'input_type'='ATTENDANCE' and not public.workforce_manual_attendance_allowed(p_company_id,(r->>'effective_from')::date)
  then raise exception 'Manual attendance is excluded for this period by company policy.';end if;
 end loop;
 -- Existing importer rechecks tenant, location, active fields, overlaps, final payroll,
 -- counts, precision, duplicate workbook and Worked ID conflicts in this transaction.
 batch:=public.workforce_apply_payout_import_with_review_reopen(p_company_id,p_effective_from,p_effective_to,p_file_name,p_file_sha256,p_rows,p_actor_user_id,p_allowed_location_ids);
 insert into public.workforce_payout_input_action_events(company_id,batch_id,row_number,actor_user_id,action,previous_value,entered_value,resulting_value)
 select p_company_id,batch,(r.value->>'row_number')::integer,p_actor_user_id,r.value->>'requested_action',
  (r.value->>'previous_value')::numeric,(r.value->>'entered_value')::numeric,(r.value->>'numeric_value')::numeric
 from jsonb_array_elements(p_rows) r where r.value->>'requested_action' in('ADDITION','REDUCTION');
 return batch;
end $$;
revoke all on function public.workforce_apply_relative_payout_import(uuid,date,date,text,text,jsonb,uuid,uuid[],text) from public,anon,authenticated;
grant execute on function public.workforce_apply_relative_payout_import(uuid,date,date,text,text,jsonb,uuid,uuid[],text) to service_role;
notify pgrst,'reload schema';
commit;
