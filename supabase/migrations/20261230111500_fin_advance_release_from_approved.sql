-- fin_gate checks the row being written. An app-approved advance must also have been
-- releasable before that write, so a stale click cannot release a returned or rejected one.
create or replace function public.fin_require_review(p payment_requests)
returns void language plpgsql set search_path = public as $$
declare state jsonb:=fin_review_state(p,null);
begin
 if (state->>'approved')::boolean is not true then
  raise exception '% · %',p.request_no,coalesce(state->>'block','Finance approval required before release.');
 end if;
 -- Inside the BEFORE trigger this still reads the stored row.
 if (state->>'appApproved')::boolean is true and not exists (
  select from payment_requests stored where stored.company_id=p.company_id and stored.id=p.id
   and (lower(stored.status) in ('approved','owner_approved','processing')
    or (stored.status='resubmitted' and stored.approval_status='RE_APPROVED'))
 ) then
  raise exception '% · This advance is no longer approved for release. Refresh.',p.request_no;
 end if;
end $$;

revoke all on function public.fin_require_review(payment_requests) from public,anon,authenticated;
grant execute on function public.fin_require_review(payment_requests) to service_role;
