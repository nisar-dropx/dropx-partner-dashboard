-- Only new station transitions become due. Leave historical rows, People
-- reimbursements, pay advances and their existing delivery records untouched.
alter table public.payment_requests add column if not exists station_mail_due_at timestamptz;

create or replace function public.mark_station_payment_mail_due()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.source_system is not null and new.source_system <> 'OPS_ADHOC_DA' then
    return new;
  end if;
  if new.status = 'approved' and new.approval_status = 'FINAL_APPROVED'
     and new.current_approver_user_id is null
     and (tg_op = 'INSERT' or old.status is distinct from new.status
          or old.approval_status is distinct from new.approval_status
          or old.current_approver_user_id is not null) then
    new.station_mail_due_at := clock_timestamp();
    new.details_required_email_sent_at := null;
  elsif new.status = 'processed' and new.bank_status = 'Paid'
     and (tg_op = 'INSERT' or old.status is distinct from new.status
          or old.bank_status is distinct from new.bank_status) then
    new.station_mail_due_at := clock_timestamp();
  end if;
  return new;
end;
$$;
drop trigger if exists mark_station_payment_mail_due on public.payment_requests;
create trigger mark_station_payment_mail_due
before insert or update of status, approval_status, bank_status, current_approver_user_id
on public.payment_requests for each row execute function public.mark_station_payment_mail_due();

-- Apply exclusions before limiting the batch. A busy station, missing mailbox
-- or an ambiguous SMTP result must never starve the following stations.
create or replace function public.due_station_payment_mail()
returns table (id uuid, company_id uuid, kind text)
language sql stable security invoker set search_path = '' as $$
  with candidates as (
    select p.id, p.company_id, p.location_id, p.station_mail_due_at,
      case when p.status = 'processed' then 'payment_processed' else 'payment_details_required' end as event
    from public.payment_requests p
    join public.stations s on s.company_id = p.company_id and s.id = p.location_id
    where p.station_mail_due_at is not null
      and (p.source_system is null or p.source_system = 'OPS_ADHOC_DA')
      and btrim(s.station_email) ~ '^[^@,;[:space:]]+@[^@,;[:space:]]+$'
      and ((p.status = 'approved' and p.approval_status in ('FINAL_APPROVED','APPROVED')
            and p.current_approver_user_id is null and p.details_required_email_sent_at is null)
        or (p.status = 'processed' and p.bank_status = 'Paid'
            and nullif(btrim(p.utr_cin),'') is not null and p.processed_email_sent_at is null))
  ), eligible as (
    select c.*, row_number() over (partition by company_id, location_id order by station_mail_due_at,id) as turn
    from candidates c
    where not exists (
      select 1 from public.payment_email_attempts a
      where a.company_id = c.company_id and a.request_id = c.id and a.event_type = c.event
        and (c.event = 'payment_processed' or a.created_at >= c.station_mail_due_at)
        and (a.status in ('sending','accepted','uncertain')
          or (a.status = 'failed' and a.created_at > now() - interval '5 minutes'))
    )
  )
  select e.id,e.company_id,case when e.event = 'payment_processed' then 'processed' else 'details' end
  from eligible e order by e.turn,e.station_mail_due_at,e.id limit 200
$$;
revoke all on function public.due_station_payment_mail() from public, anon, authenticated;
grant execute on function public.due_station_payment_mail() to service_role;
