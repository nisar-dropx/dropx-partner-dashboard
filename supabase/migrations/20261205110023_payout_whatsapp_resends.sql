begin;
create table if not exists public.payout_whatsapp_resends (
 id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies(id),
 operation_id uuid not null,request_hash text not null,audience text not null check(audience in('workforce','helpers')),
 subject_id uuid not null,publication_ids uuid[] not null,period_start date not null,period_end date not null,
 notification_config jsonb not null,requested_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 status text not null default 'pending' check(status in('pending','sending','sent','failed','uncertain')),
 attempted_at timestamptz,provider_message_id text,error_message text,
 unique(company_id,operation_id,audience,subject_id),check(cardinality(publication_ids) between 1 and 200)
);
alter table public.payout_whatsapp_resends enable row level security;
revoke all on public.payout_whatsapp_resends from public,anon,authenticated,service_role;
grant select,insert,update on public.payout_whatsapp_resends to service_role;
create index if not exists payout_whatsapp_resends_queue_idx on public.payout_whatsapp_resends(created_at) where status='pending';
create index if not exists payout_whatsapp_resends_publications_idx on public.payout_whatsapp_resends using gin(publication_ids);
create index if not exists payout_whatsapp_resends_subject_idx on public.payout_whatsapp_resends(company_id,audience,subject_id,period_start,period_end);

create or replace function public.guard_payout_whatsapp_resend_immutable() returns trigger language plpgsql set search_path='' as $$
begin
 if row(new.id,new.company_id,new.operation_id,new.request_hash,new.audience,new.subject_id,new.publication_ids,new.period_start,new.period_end,new.notification_config,new.requested_by,new.created_at)
 is distinct from row(old.id,old.company_id,old.operation_id,old.request_hash,old.audience,old.subject_id,old.publication_ids,old.period_start,old.period_end,old.notification_config,old.requested_by,old.created_at)
 then raise exception 'Resend request evidence is immutable.';end if;
 if new.status<>old.status and not ((old.status='pending' and new.status='sending') or (old.status='sending' and new.status in('sent','failed','uncertain')))
 then raise exception 'Invalid resend delivery transition.';end if;
 return new;
end $$;
drop trigger if exists payout_whatsapp_resend_immutable on public.payout_whatsapp_resends;
create trigger payout_whatsapp_resend_immutable before update on public.payout_whatsapp_resends for each row execute function public.guard_payout_whatsapp_resend_immutable();

create or replace function public.queue_payout_whatsapp_resends(p_company uuid,p_actor uuid,p_operation uuid,p_audience text,p_jobs jsonb,p_locations uuid[])
returns jsonb language plpgsql security invoker set search_path='' as $$
declare job jsonb; pub jsonb; pubs jsonb; ids uuid[]; table_name text; subject_column text; v_request_hash text; newer boolean; seen uuid[]:='{}';
begin
 if p_company is null or p_actor is null or p_operation is null or p_audience is null or p_audience not in('workforce','helpers')
 or jsonb_typeof(p_jobs) is distinct from 'array' or jsonb_array_length(p_jobs) not between 1 and 100
 then raise exception 'Choose 1–100 published recipients.';end if;
 perform public.lock_workforce_payment_allocation_company(p_company);
 v_request_hash:=md5(p_audience||p_jobs::text);
 if exists(select 1 from public.payout_whatsapp_resends r where r.company_id=p_company and r.operation_id=p_operation) then
  if exists(select 1 from public.payout_whatsapp_resends r where r.company_id=p_company and r.operation_id=p_operation and (r.requested_by<>p_actor or r.request_hash<>v_request_hash))
  then raise exception 'Resend operation does not match the original request.';end if;
  return (select jsonb_agg(id) from public.payout_whatsapp_resends where company_id=p_company and operation_id=p_operation);
 end if;
 table_name:=case when p_audience='helpers' then 'helper_payout_publications' else 'workforce_payout_publications' end;
 subject_column:=case when p_audience='helpers' then 'helper_id' else 'workforce_id' end;
 for job in select value from jsonb_array_elements(p_jobs) loop
  if (job->>'subject_id')::uuid=any(seen) then raise exception 'Select each recipient once.';end if;
  seen:=array_append(seen,(job->>'subject_id')::uuid);
  select array_agg(value::uuid) into ids from jsonb_array_elements_text(job->'publication_ids');
  if cardinality(ids) not between 1 and 200 or ids is null then raise exception 'Published payment IDs are required.';end if;
  execute format('select jsonb_agg(to_jsonb(p)) from public.%I p where p.company_id=$1 and p.id=any($2)',table_name) into pubs using p_company,ids;
  if coalesce(jsonb_array_length(pubs),0)<>cardinality(ids) then raise exception 'A published payment is unavailable in this company.';end if;
  for pub in select value from jsonb_array_elements(pubs) loop
   if (pub->>subject_column)::uuid<>(job->>'subject_id')::uuid or (p_locations is not null and not ((pub->>'station_id')::uuid=any(p_locations)))
   then raise exception 'Published payment is outside your recipient or location scope.';end if;
   if pub->>'period_start'<>job->>'period_start' or pub->>'period_end'<>job->>'period_end'
    or pub->>'notification_status' in('pending','sending','uncertain')
    or (p_audience='workforce' and pub->>'publication_kind'<>'worksheet') then raise exception 'Payment notification is not ready for resend.';end if;
   execute format('select exists(select 1 from public.%I p where p.company_id=$1 and p.%I=$2 and p.station_id=$3 and p.period_start=$4 and p.period_end=$5 and p.revision>$6)',table_name,subject_column)
    into newer using p_company,(job->>'subject_id')::uuid,(pub->>'station_id')::uuid,(pub->>'period_start')::date,(pub->>'period_end')::date,(pub->>'revision')::integer;
   if newer then raise exception 'Published payout changed. Refresh before resending.';end if;
   if not exists(select 1 from public.workforce_payout_review_submissions s where s.company_id=p_company and s.id=(pub->>'review_submission_id')::uuid and s.status in('under_review','approved'))
   then raise exception 'This payment is no longer published for review or approval.';end if;
  end loop;
  execute format('select exists(select 1 from public.%I p where p.company_id=$1 and p.%I=$2 and p.period_start=$3 and p.period_end=$4 and p.notification_status in (''pending'',''sending'',''uncertain''))',table_name,subject_column)
   into newer using p_company,(job->>'subject_id')::uuid,(job->>'period_start')::date,(job->>'period_end')::date;
  if newer then raise exception 'An original notification is queued or needs delivery verification for this recipient.';end if;
  if exists(select 1 from public.payout_whatsapp_resends r where r.company_id=p_company and r.audience=p_audience and r.subject_id=(job->>'subject_id')::uuid
   and r.period_start=(job->>'period_start')::date and r.period_end=(job->>'period_end')::date and r.status in('pending','sending','uncertain'))
  then raise exception 'A resend is already queued or needs delivery verification for this recipient.';end if;
  if job->'notification_config'->>'whatsapp_notification_enabled' is distinct from 'true'
   or coalesce(job->'notification_config'->>'recipient','') !~ '^[0-9]{11,15}$' then raise exception 'A valid WhatsApp recipient and configuration are required.';end if;
  insert into public.payout_whatsapp_resends(company_id,operation_id,request_hash,audience,subject_id,publication_ids,period_start,period_end,notification_config,requested_by)
  values(p_company,p_operation,v_request_hash,p_audience,(job->>'subject_id')::uuid,ids,(job->>'period_start')::date,(job->>'period_end')::date,job->'notification_config',p_actor);
 end loop;
 return (select jsonb_agg(id) from public.payout_whatsapp_resends where company_id=p_company and operation_id=p_operation);
end $$;

create or replace function public.claim_payout_whatsapp_resend(p_id uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
declare result jsonb;
begin
 update public.payout_whatsapp_resends r set status='sending',attempted_at=clock_timestamp() where r.id=p_id and r.status='pending' returning to_jsonb(r) into result;
 return result;
end $$;
revoke all on function public.queue_payout_whatsapp_resends(uuid,uuid,uuid,text,jsonb,uuid[]) from public,anon,authenticated;
revoke all on function public.claim_payout_whatsapp_resend(uuid) from public,anon,authenticated;
revoke all on function public.guard_payout_whatsapp_resend_immutable() from public,anon,authenticated;
grant execute on function public.queue_payout_whatsapp_resends(uuid,uuid,uuid,text,jsonb,uuid[]),public.claim_payout_whatsapp_resend(uuid) to service_role;
notify pgrst,'reload schema';
commit;
