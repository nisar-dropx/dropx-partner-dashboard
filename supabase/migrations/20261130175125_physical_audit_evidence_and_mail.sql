create table public.ops_physical_audit_evidence (
 audit_id uuid not null references public.ops_physical_audits(id),
 company_id uuid not null, tracking_id text not null,
 data jsonb not null, fetched_at timestamptz not null default now(),
 primary key(audit_id,tracking_id)
);
create table public.ops_physical_audit_mail (
 audit_id uuid primary key references public.ops_physical_audits(id),
 company_id uuid not null, location_id uuid not null,
 status text not null default 'pending' check(status in ('pending','sending','sent','blocked','uncertain')),
 created_at timestamptz not null default now(), started_at timestamptz, sent_at timestamptz,
 message_id text, recipients jsonb, error text
);
alter table public.ops_physical_audit_evidence enable row level security;
alter table public.ops_physical_audit_mail enable row level security;
revoke all on public.ops_physical_audit_evidence,public.ops_physical_audit_mail from public,anon,authenticated;
grant select,insert,update on public.ops_physical_audit_evidence,public.ops_physical_audit_mail to service_role;
create function public.queue_physical_audit_mail() returns trigger language plpgsql security invoker set search_path=public as $$
begin
 if new.status='completed' and old.status='scanning' and new.completion->>'notify'='true' and new.completion->>'result'='discrepancies' then
  insert into public.ops_physical_audit_mail(audit_id,company_id,location_id) values(new.id,new.company_id,new.location_id) on conflict(audit_id) do nothing;
 end if;
 return new;
end $$;
revoke all on function public.queue_physical_audit_mail() from public,anon,authenticated;
grant execute on function public.queue_physical_audit_mail() to service_role;
create trigger physical_audit_mail_after_close after update of status on public.ops_physical_audits for each row execute function public.queue_physical_audit_mail();
