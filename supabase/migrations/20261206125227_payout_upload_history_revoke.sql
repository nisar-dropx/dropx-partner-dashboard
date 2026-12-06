begin;

-- Preserve the November cutoff: only new batches qualify. Never re-enable old inputs.
alter table public.workforce_payout_import_batches add column if not exists undo_version integer;
create table if not exists public.workforce_payout_import_changes (
 id bigint generated always as identity primary key,
 company_id uuid not null references public.companies(id),
 batch_id uuid not null references public.workforce_payout_import_batches(id),
 table_name text not null,
 record_id uuid not null,
 before_value jsonb,
 after_value jsonb,
 created_at timestamptz not null default clock_timestamp()
);
create index if not exists workforce_payout_import_changes_batch_idx
 on public.workforce_payout_import_changes(company_id,batch_id,id);
create table if not exists public.workforce_payout_import_revocations (
 batch_id uuid primary key references public.workforce_payout_import_batches(id),
 company_id uuid not null references public.companies(id),
 revoked_by uuid not null references auth.users(id),
 revoked_at timestamptz not null default clock_timestamp(),
 reason text not null check(length(btrim(reason)) between 3 and 1000),
 changed_records integer not null,
 mode text not null check(mode in ('restore','remove_remaining'))
);
alter table public.workforce_payout_import_changes enable row level security;
alter table public.workforce_payout_import_revocations enable row level security;
revoke all on public.workforce_payout_import_changes, public.workforce_payout_import_revocations from public,anon,authenticated,service_role;
grant select,insert on public.workforce_payout_import_changes, public.workforce_payout_import_revocations to service_role;
grant usage,select on sequence public.workforce_payout_import_changes_id_seq to service_role;

create or replace function public.capture_workforce_import_context()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 new.undo_version:=1;
 perform set_config('app.payout_import_capture',jsonb_build_object('company',new.company_id,'batch',new.id)::text,true);
 return new;
end $$;
drop trigger if exists workforce_import_capture_context on public.workforce_payout_import_batches;
create trigger workforce_import_capture_context before insert on public.workforce_payout_import_batches
for each row execute function public.capture_workforce_import_context();

create or replace function public.capture_workforce_import_change()
returns trigger language plpgsql security invoker set search_path='' as $$
declare ctx jsonb; before_data jsonb; after_data jsonb; identity_data jsonb;
begin
 if tg_op<>'INSERT' then before_data:=to_jsonb(old);end if;
 if tg_op<>'DELETE' then after_data:=to_jsonb(new);end if;
 identity_data:=coalesce(after_data,before_data);
 ctx:=nullif(current_setting('app.payout_import_capture',true),'')::jsonb;
 if ctx->>'company'=identity_data->>'company_id' and ctx->>'batch' is not null then
  insert into public.workforce_payout_import_changes(company_id,batch_id,table_name,record_id,before_value,after_value)
  values((ctx->>'company')::uuid,(ctx->>'batch')::uuid,tg_table_name,(identity_data->>'id')::uuid,before_data,after_data);
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
do $$ declare t text;begin
 foreach t in array array['workforce_payout_attendance_values','workforce_payout_attendance_overrides',
  'workforce_custom_production_inputs','workforce_payment_field_overrides','workforce_additional_payment_values','workforce_payout_deduction_values'] loop
  execute format('drop trigger if exists payout_import_capture_change on public.%I',t);
  execute format('create trigger payout_import_capture_change after insert or update or delete on public.%I for each row execute function public.capture_workforce_import_change()',t);
 end loop;
end $$;

-- Snapshot capture must not leak into another operation in the same transaction.
do $$ declare body text;begin
 body:=pg_get_functiondef('public.workforce_apply_payout_import(uuid,date,date,text,text,jsonb,uuid,uuid[])'::regprocedure);
 if position('-- reset-upload-capture' in body)=0 then
  if position('  return v_batch_id;' in body)=0 then raise exception 'Import capture reset anchor missing';end if;
  body:=replace(body,'  return v_batch_id;',E'  -- reset-upload-capture\n  perform set_config(''app.payout_import_capture'','''',true);\n  return v_batch_id;');
  execute body;
 end if;
end $$;

create or replace function public.workforce_revoke_payout_import(
 p_company uuid,p_batch uuid,p_actor uuid,p_reason text,p_allowed_locations uuid[] default null
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare b public.workforce_payout_import_batches; c record; t text; current_data jsonb; prior jsonb;
 fields text; updates text; changed integer:=0; mode text; identity_data jsonb; date_from date;date_to date;
begin
 if p_company is null or p_actor is null or length(btrim(coalesce(p_reason,''))) not between 3 and 1000 then
  raise exception 'Enter a reason for revoking this upload (3–1000 characters).';end if;
 perform public.lock_workforce_payment_allocation_company(p_company);
 select * into b from public.workforce_payout_import_batches where company_id=p_company and id=p_batch for update;
 if not found then raise exception 'This upload was not found in your company.';end if;
 if not exists(select 1 from public.workforce_payout_import_rows where batch_id=p_batch and company_id=p_company)
  or (p_allowed_locations is not null and exists(select 1 from public.workforce_payout_import_rows
   where batch_id=p_batch and company_id=p_company and not(station_id=any(p_allowed_locations)))) then
  raise exception 'Revoking the entire upload requires access to every affected location.';end if;
 if exists(select 1 from public.workforce_payout_import_revocations where batch_id=p_batch and company_id=p_company) then
  return jsonb_build_object('alreadyRevoked',true,'changedRecords',0);end if;
 if b.status<>'committed' then raise exception 'Only a committed upload can be revoked.';end if;
 -- Keep workforce, month, bank and review locks in force. Do not reopen saved decisions.
 perform 1 from public.workforce w where w.company_id=p_company and w.id in
  (select workforce_id from public.workforce_payout_import_rows where batch_id=p_batch and company_id=p_company)
 order by w.id for update;
 perform set_config('app.payout_import_capture','',true);
 mode:=case when b.undo_version=1 then 'restore' else 'remove_remaining' end;

 -- Historical imports did not record pre-images. Remove only their surviving
 -- source rows; do not pretend that an old CLEAR can be undone.
 if b.undo_version is null then
  if exists(select 1 from public.workforce_payout_import_rows where batch_id=p_batch and action='CLEAR') then
   raise exception 'This older upload includes Clear actions without a prior-value snapshot. Use a new correction upload for those rows.';end if;
  foreach t in array array['workforce_payout_attendance_values','workforce_payout_attendance_overrides',
   'workforce_custom_production_inputs','workforce_payment_field_overrides','workforce_additional_payment_values','workforce_payout_deduction_values'] loop
   for current_data in execute format('select to_jsonb(v) from public.%I v where company_id=$1 and %I=$2 for update',t,
    case when t='workforce_additional_payment_values' then 'import_batch_id' else 'source_batch_id' end) using p_company,p_batch loop
    insert into public.workforce_payout_import_changes(company_id,batch_id,table_name,record_id,before_value,after_value)
     values(p_company,p_batch,t,(current_data->>'id')::uuid,null,current_data);
   end loop;
  end loop;
 end if;

 for c in select * from public.workforce_payout_import_changes where company_id=p_company and batch_id=p_batch order by id desc loop
  if c.table_name<>all(array['workforce_payout_attendance_values','workforce_payout_attendance_overrides',
   'workforce_custom_production_inputs','workforce_payment_field_overrides','workforce_additional_payment_values','workforce_payout_deduction_values']) then
   raise exception 'Unsupported upload source. Contact support with this upload ID.';end if;
  execute format('select to_jsonb(v) from public.%I v where company_id=$1 and id=$2 for update',c.table_name)
   into current_data using p_company,c.record_id;
  if (current_data - array['updated_at','updated_by']) is distinct from (c.after_value - array['updated_at','updated_by']) then
   raise exception 'This upload has later changes. Revoke the newer upload first or correct the affected rows individually. Original upload: %.',b.file_name;
  end if;
  identity_data:=coalesce(c.after_value,c.before_value);
  if p_allowed_locations is not null and not((identity_data->>'station_id')::uuid=any(p_allowed_locations)) then
   raise exception 'An affected input is outside your location access.';end if;
  date_from:=coalesce(identity_data->>'work_date',identity_data->>'effective_from')::date;
  date_to:=coalesce(identity_data->>'work_date',identity_data->>'effective_to')::date;
  -- Revoke is more restrictive than editing an attendance input: bank-in-flight
  -- records must not be rolled back underneath a processing payment.
  perform public.workforce_assert_payout_not_processing(p_company,(identity_data->>'workforce_id')::uuid,date_from,date_to);
  if c.before_value is null then
   execute format('delete from public.%I where company_id=$1 and id=$2',c.table_name) using p_company,c.record_id;
  else
   prior:=c.before_value || jsonb_build_object('updated_by',p_actor,'updated_at',clock_timestamp());
   if exists(select 1 from public.workforce_payout_import_revocations where batch_id=coalesce(prior->>'source_batch_id',prior->>'import_batch_id')::uuid) then
    raise exception 'The previous input was already revoked. Use a correction upload instead.';end if;
   select string_agg(format('%I',a.attname),',' order by a.attnum),
    string_agg(format('%1$I=excluded.%1$I',a.attname),',' order by a.attnum) filter(where a.attname<>'id')
    into fields,updates from pg_attribute a where a.attrelid=('public.'||c.table_name)::regclass
     and a.attnum>0 and not a.attisdropped and a.attgenerated='';
   execute format('insert into public.%1$I (%2$s) select %2$s from jsonb_populate_record(null::public.%1$I,$1) on conflict(id) do update set %3$s',c.table_name,fields,updates) using prior;
  end if;
  perform public.enqueue_workforce_payout_dependency_refresh(p_company,(identity_data->>'workforce_id')::uuid,
   (identity_data->>'station_id')::uuid,date_from,date_to,p_actor);
  changed:=changed+1;
 end loop;
 insert into public.workforce_payout_import_revocations(batch_id,company_id,revoked_by,reason,changed_records,mode)
 values(p_batch,p_company,p_actor,btrim(p_reason),changed,mode);
 return jsonb_build_object('changedRecords',changed,'mode',mode,'alreadyRevoked',false);
end $$;

create or replace function public.workforce_payout_upload_history(
 p_company uuid,p_from date,p_to date,p_allowed_locations uuid[] default null,p_offset integer default 0,p_batch uuid default null,
 p_search text default '',p_state text default 'all'
) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb; states jsonb:='[]';
begin
 if p_from is null or p_to is null or p_to<p_from or p_to-p_from>366 or p_offset<0 then raise exception 'Choose a date range up to one year.';end if;
 if length(coalesce(p_search,''))>100 or p_state not in ('all','recorded','revoked') then raise exception 'Choose a valid history filter.';end if;
 if p_batch is null then
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id desc),'[]') into result from (
   select b.id,b.file_name,b.effective_from,b.effective_to,b.created_at,b.undo_version,
    coalesce(p.full_name,'User unavailable') as uploaded_by,
    count(r.id) as visible_rows,count(distinct r.workforce_id) as associates,
    array_agg(distinct r.input_type) as input_types,
    count(*) filter(where r.input_type='ATTENDANCE' and not public.workforce_manual_attendance_row_allowed(r.company_id,r.effective_from,r.batch_id)) as excluded_attendance_rows,
    v.revoked_at,v.reason as revoke_reason,coalesce(rp.full_name,'User unavailable') as revoked_by,
    not exists(select 1 from public.workforce_payout_import_rows hidden where hidden.batch_id=b.id
     and p_allowed_locations is not null and not(hidden.station_id=any(p_allowed_locations))) as can_revoke_scope
   from public.workforce_payout_import_batches b join public.workforce_payout_import_rows r on r.batch_id=b.id and r.company_id=p_company
   join public.workforce w on w.id=r.workforce_id and w.company_id=p_company
   join public.stations s on s.id=r.station_id and s.company_id=p_company
   left join public.profiles p on p.id=b.created_by and p.company_id=p_company
   left join public.workforce_payout_import_revocations v on v.batch_id=b.id and v.company_id=p_company
   left join public.profiles rp on rp.id=v.revoked_by and rp.company_id=p_company
   where b.company_id=p_company and b.effective_from<=p_to and b.effective_to>=p_from
    and (p_allowed_locations is null or r.station_id=any(p_allowed_locations))
    and (p_state='all' or (p_state='revoked' and v.batch_id is not null) or (p_state='recorded' and v.batch_id is null))
   group by b.id,p.full_name,v.revoked_at,v.reason,rp.full_name
   having coalesce(btrim(p_search),'')='' or bool_or(position(lower(btrim(p_search)) in lower(concat_ws(' ',b.file_name,p.full_name,w.full_name,r.dropx_id_snapshot,s.station_code)))>0)
   order by b.created_at desc,b.id desc limit 51 offset p_offset
  ) x;
  select coalesce(jsonb_agg(x.state),'[]') into states from (
   select distinct case when v.batch_id is null then 'recorded' else 'revoked' end as state
   from public.workforce_payout_import_batches b
   join public.workforce_payout_import_rows r on r.batch_id=b.id and r.company_id=p_company
   join public.workforce w on w.id=r.workforce_id and w.company_id=p_company
   join public.stations s on s.id=r.station_id and s.company_id=p_company
   left join public.profiles p on p.id=b.created_by and p.company_id=p_company
   left join public.workforce_payout_import_revocations v on v.batch_id=b.id and v.company_id=p_company
   where b.company_id=p_company and b.effective_from<=p_to and b.effective_to>=p_from
    and (p_allowed_locations is null or r.station_id=any(p_allowed_locations))
    and (coalesce(btrim(p_search),'')='' or position(lower(btrim(p_search)) in lower(concat_ws(' ',b.file_name,p.full_name,w.full_name,r.dropx_id_snapshot,s.station_code)))>0)
  ) x;
 else
  select coalesce(jsonb_agg(to_jsonb(x) order by x.row_number),'[]') into result from (
   select r.id,r.row_number,r.dropx_id_snapshot as dropx_id,w.full_name,s.station_code,
    r.input_type,r.action,r.field_code_snapshot as field_code,r.effective_from,r.effective_to,
    r.numeric_value,r.text_value,r.work_minutes,r.remark,
    case when r.input_type='ATTENDANCE' then public.workforce_manual_attendance_row_allowed(r.company_id,r.effective_from,r.batch_id) else true end as attendance_allowed,
    a.action as relative_action,a.previous_value,a.entered_value,a.resulting_value
   from public.workforce_payout_import_rows r
   join public.workforce w on w.id=r.workforce_id and w.company_id=r.company_id
   join public.stations s on s.id=r.station_id and s.company_id=r.company_id
   left join public.workforce_payout_input_action_events a on a.company_id=r.company_id and a.batch_id=r.batch_id and a.row_number=r.row_number
   where r.company_id=p_company and r.batch_id=p_batch and (p_allowed_locations is null or r.station_id=any(p_allowed_locations))
   order by r.row_number limit 201 offset p_offset
  ) x;
 end if;
 return jsonb_build_object('rows',result,'states',states);
end $$;
revoke all on function public.capture_workforce_import_context(),public.capture_workforce_import_change(),
 public.workforce_revoke_payout_import(uuid,uuid,uuid,text,uuid[]),
 public.workforce_payout_upload_history(uuid,date,date,uuid[],integer,uuid,text,text) from public,anon,authenticated;
grant execute on function public.capture_workforce_import_context(),public.capture_workforce_import_change(),
 public.workforce_revoke_payout_import(uuid,uuid,uuid,text,uuid[]),
 public.workforce_payout_upload_history(uuid,date,date,uuid[],integer,uuid,text,text) to service_role;
notify pgrst,'reload schema';
commit;
