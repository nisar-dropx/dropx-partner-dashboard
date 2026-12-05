begin;

-- A compact version of the same Helper dependencies used to publish/bank a payout.
create or replace function public.helper_payout_input_action_snapshot(
 p_company_id uuid,p_period_start date,p_period_end date,p_rows jsonb
) returns text language sql stable security invoker set search_path='' as $$
 select md5(coalesce(string_agg(concat_ws('|',s.helper_id,s.station_id,
 s.payout_source_change_id,s.payout_dependency_hash),E'\n' order by s.helper_id,s.station_id),''))
 from public.helper_payout_dependency_state(p_company_id,p_period_start,p_period_end,p_rows) s;
$$;
revoke all on function public.helper_payout_input_action_snapshot(uuid,date,date,jsonb) from public,anon,authenticated;
grant execute on function public.helper_payout_input_action_snapshot(uuid,date,date,jsonb) to service_role;

create table if not exists public.helper_payout_input_action_events (
 company_id uuid not null references public.companies(id),
 batch_id uuid not null references public.helper_payout_import_batches(id),
 row_number integer not null,actor_user_id uuid not null,
 action text not null check(action in ('ADDITION','REDUCTION')),
 previous_value numeric(18,4) not null check(previous_value>=0),
 entered_value numeric(18,4) not null check(entered_value>=0),
 resulting_value numeric(18,4) not null check(resulting_value>=0),
 created_at timestamptz not null default now(),
 primary key(company_id,batch_id,row_number)
);
alter table public.helper_payout_input_action_events enable row level security;
create index if not exists helper_payout_input_action_events_batch_idx on public.helper_payout_input_action_events(batch_id);
revoke all on public.helper_payout_input_action_events from public,anon,authenticated,service_role;
grant select,insert on public.helper_payout_input_action_events to service_role;

-- Preserve all existing importer checks; allow an explicit/current units rate.
do $patch$
declare definition text;
begin
 definition:=pg_get_functiondef('public.helper_apply_payout_import(uuid,date,date,text,text,jsonb,uuid,uuid[])'::regprocedure);
 if position('-- helper-relative-rate-support' in definition)=0 then
  if position('v_additional_field.default_rate_value' in definition)=0 or position('if v_input_type = ''ADDITIONAL_PAYMENT'' then' in definition)=0
  then raise exception 'Helper importer rate patch anchor missing.';end if;
  definition:=replace(definition,'v_additional_field.default_rate_value',
   'coalesce(nullif(v_row ->> ''rate_value'', '''')::numeric, v_additional_field.default_rate_value)');
  definition:=replace(definition,'    if v_input_type = ''ADDITIONAL_PAYMENT'' then', $rate$
  -- helper-relative-rate-support
  if nullif(v_row ->> 'rate_value','') is not null and (
    v_input_type <> 'ADDITIONAL_PAYMENT' or v_action <> 'UPSERT'
    or (v_row ->> 'rate_value')::numeric < 0 or (v_row ->> 'rate_value')::numeric > 999999999
    or (v_row ->> 'rate_value')::numeric <> round((v_row ->> 'rate_value')::numeric,4)
  ) then raise exception 'Invalid Helper additional payment rate.';end if;
  if v_input_type = 'ADDITIONAL_PAYMENT' then$rate$);
  execute definition;
 end if;
end $patch$;

create or replace function public.helper_apply_relative_payout_import(
 p_company_id uuid,p_effective_from date,p_effective_to date,p_file_name text,p_file_sha256 text,
 p_rows jsonb,p_actor_user_id uuid,p_allowed_location_ids uuid[],p_expected_hash text
) returns uuid language plpgsql security invoker set search_path='' as $$
declare r jsonb; batch uuid; prior numeric; delta numeric; result numeric; action text;
begin
 if p_company_id is null or p_actor_user_id is null or p_rows is null or jsonb_typeof(p_rows)<>'array'
  or jsonb_array_length(p_rows) not between 1 and 10000 then raise exception 'Choose 1–10000 Helper payout input lines.';end if;
 perform public.lock_workforce_payment_allocation_company(p_company_id);
 perform pg_advisory_xact_lock(hashtextextended('helper-payout-inputs:' || p_company_id::text,0));
 perform 1 from public.helpers h where h.company_id=p_company_id
  and h.id in(select distinct (value->>'helper_id')::uuid from jsonb_array_elements(p_rows)) order by h.id for update;
 select b.id into batch from public.helper_payout_import_batches b
  where b.company_id=p_company_id and b.effective_from=p_effective_from and b.effective_to=p_effective_to
   and b.file_sha256=p_file_sha256 and b.status='committed';
 if found then return batch;end if;
 if p_expected_hash is null or p_expected_hash is distinct from public.helper_payout_input_action_snapshot(p_company_id,p_effective_from,p_effective_to,p_rows)
 then raise exception 'Helper payout inputs changed after validation. Preview again before applying Addition or Reduction.';end if;
 for r in select value from jsonb_array_elements(p_rows) loop
  action:=r->>'requested_action';
  if action is null then continue;end if;
  if action not in ('ADDITION','REDUCTION') or r->>'action' is distinct from 'UPSERT' then raise exception 'Invalid relative Helper payout action.';end if;
  prior:=(r->>'previous_value')::numeric;delta:=(r->>'entered_value')::numeric;result:=(r->>'numeric_value')::numeric;
  if prior is null or delta is null or result is null or prior<0 or delta<0 or result<0
   or result<>round(prior+case when action='REDUCTION' then -delta else delta end,4)
  then raise exception 'Invalid before/after value for row %.',r->>'row_number';end if;
 end loop;
 -- Original importer rechecks scope, exact periods, overlap, fields, attendance
 -- limits, processing/finalization locks and the workbook identity atomically.
 batch:=public.helper_apply_payout_import(p_company_id,p_effective_from,p_effective_to,p_file_name,p_file_sha256,p_rows,p_actor_user_id,p_allowed_location_ids);
 insert into public.helper_payout_input_action_events(company_id,batch_id,row_number,actor_user_id,action,previous_value,entered_value,resulting_value)
 select p_company_id,batch,(r.value->>'row_number')::integer,p_actor_user_id,r.value->>'requested_action',
  (r.value->>'previous_value')::numeric,(r.value->>'entered_value')::numeric,(r.value->>'numeric_value')::numeric
 from jsonb_array_elements(p_rows) r where r.value->>'requested_action' in('ADDITION','REDUCTION');
 return batch;
end $$;
revoke all on function public.helper_apply_relative_payout_import(uuid,date,date,text,text,jsonb,uuid,uuid[],text) from public,anon,authenticated;
grant execute on function public.helper_apply_relative_payout_import(uuid,date,date,text,text,jsonb,uuid,uuid[],text) to service_role;
notify pgrst,'reload schema';
commit;
