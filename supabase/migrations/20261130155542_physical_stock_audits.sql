create table public.ops_physical_audits (
 id uuid primary key, company_id uuid not null, location_id uuid not null,
 station_code text not null, created_by uuid not null, created_by_name text not null,
 created_at timestamptz not null default now(), source_at timestamptz not null,
 baseline jsonb not null check(jsonb_typeof(baseline)='object'),
 status text not null default 'scanning' check(status in ('scanning','completed','cancelled')),
 completed_at timestamptz, completion jsonb
);
create unique index ops_physical_audits_one_active on public.ops_physical_audits(company_id,location_id) where status='scanning';
create index ops_physical_audits_scope on public.ops_physical_audits(company_id,location_id,created_at desc);
create table public.ops_physical_audit_events (
 id uuid primary key, audit_id uuid not null references public.ops_physical_audits(id),
 company_id uuid not null, actor_id uuid not null, actor_name text not null,
 created_at timestamptz not null default now(), kind text not null check(kind in ('scan','label','check','complete','cancel')),
 tracking_id text, duplicate boolean not null default false, data jsonb not null default '{}'::jsonb
);
create index ops_physical_audit_events_session on public.ops_physical_audit_events(audit_id,created_at);
create index ops_physical_audit_events_tid on public.ops_physical_audit_events(audit_id,tracking_id) where kind='scan';
alter table public.ops_physical_audits enable row level security;
alter table public.ops_physical_audit_events enable row level security;
revoke all on public.ops_physical_audits,public.ops_physical_audit_events from public,anon,authenticated;
grant select,insert,update on public.ops_physical_audits to service_role;
grant select,insert on public.ops_physical_audit_events to service_role;

-- Server-authorized, owner-fenced, append-only events. Row lock serializes scans and closure.
create function public.record_physical_audit_event(p_company uuid,p_audit uuid,p_actor uuid,p_name text,p_event uuid,p_kind text,p_tid text,p_data jsonb,p_version integer default null)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare a public.ops_physical_audits; e public.ops_physical_audit_events; n integer; dup boolean;
begin
 select * into a from public.ops_physical_audits where id=p_audit and company_id=p_company for update;
 if not found or a.created_by<>p_actor then raise exception 'Only the assigned auditor can update this audit'; end if;
 select * into e from public.ops_physical_audit_events where id=p_event and audit_id=p_audit;
 if found then return to_jsonb(e); end if;
 if a.status<>'scanning' then raise exception 'This audit is closed'; end if;
 if p_kind not in ('scan','label','check','complete','cancel') then raise exception 'Invalid audit action'; end if;
 if p_kind='scan' and (p_tid is null or p_tid !~ '^[A-Z0-9][A-Z0-9_-]{3,79}$') then raise exception 'Invalid tracking ID'; end if;
 if p_kind in ('complete','cancel') then
   select count(*) into n from public.ops_physical_audit_events where audit_id=p_audit;
   if p_version is null or n<>p_version then raise exception 'Audit changed. Refresh before closing'; end if;
   if p_kind='complete' and not exists(select 1 from public.ops_physical_audit_events where audit_id=p_audit and kind='check' and created_at>now()-interval '3 minutes') then raise exception 'Recheck stock before completion'; end if;
 end if;
 dup:=p_kind='scan' and exists(select 1 from public.ops_physical_audit_events where audit_id=p_audit and kind='scan' and tracking_id=p_tid);
 insert into public.ops_physical_audit_events(id,audit_id,company_id,actor_id,actor_name,kind,tracking_id,duplicate,data)
 values(p_event,p_audit,p_company,p_actor,left(p_name,200),p_kind,p_tid,dup,coalesce(p_data,'{}')) returning * into e;
 if p_kind in ('complete','cancel') then update public.ops_physical_audits set status=case when p_kind='complete' then 'completed' else 'cancelled' end,completed_at=now(),completion=p_data where id=p_audit; end if;
 return to_jsonb(e);
end $$;
revoke all on function public.record_physical_audit_event(uuid,uuid,uuid,text,uuid,text,text,jsonb,integer) from public,anon,authenticated;
grant execute on function public.record_physical_audit_event(uuid,uuid,uuid,text,uuid,text,text,jsonb,integer) to service_role;
