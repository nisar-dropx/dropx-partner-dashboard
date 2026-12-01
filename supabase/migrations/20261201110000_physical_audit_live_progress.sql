-- Compact, server-authorized progress; no expected TIDs leave this function.
create or replace function public.physical_audit_live_progress(p_company uuid,p_ids uuid[])
returns table(audit_id uuid,expected bigint,available bigint,matched bigint,labels bigint,last_scan_at timestamptz)
language plpgsql stable security invoker set search_path=public as $$
begin
 if cardinality(p_ids)>200 then raise exception 'Too many audit IDs'; end if;
 return query
 with scoped as materialized (
   select a.id,a.baseline from public.ops_physical_audits a
   where a.company_id=p_company and a.id=any(p_ids) and a.status='scanning'
 ), events as materialized (
   select e.audit_id,e.kind,e.tracking_id,e.created_at,e.data
   from public.ops_physical_audit_events e join scoped s on s.id=e.audit_id
   where e.company_id=p_company
 ), expected_ids as (
   select s.id as aid,r->>'tid' as tid from scoped s
   cross join lateral jsonb_array_elements(coalesce(s.baseline->'rows','[]'::jsonb)) r
   where r->>'kind'='expected'
   union
   select e.audit_id,r->>'tid' from events e
   cross join lateral jsonb_array_elements(coalesce(e.data->'capture'->'rows','[]'::jsonb)) r
   where e.kind='check' and r->>'kind'='expected'
 ), scanned as (
   select distinct e.audit_id as aid,e.tracking_id as tid from events e where e.kind='scan'
 ), counts as (
   select coalesce(x.aid,y.aid) as aid,count(x.tid) as expected,count(y.tid) as available,
     count(*) filter(where x.tid is not null and y.tid is not null) as matched
   from expected_ids x full join scanned y on y.aid=x.aid and y.tid=x.tid
   group by coalesce(x.aid,y.aid)
 ), activity as (
   select e.audit_id as aid,count(*) filter(where e.kind='label') as labels,
     max(e.created_at) filter(where e.kind='scan') as last_scan_at
   from events e group by e.audit_id
 )
 select s.id,coalesce(c.expected,0),coalesce(c.available,0),coalesce(c.matched,0),
   coalesce(a.labels,0),a.last_scan_at
 from scoped s left join counts c on c.aid=s.id left join activity a on a.aid=s.id;
end $$;
revoke all on function public.physical_audit_live_progress(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.physical_audit_live_progress(uuid,uuid[]) to service_role;

