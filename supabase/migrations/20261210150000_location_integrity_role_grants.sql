-- Grant location_integrity page permission to designated roles.
--
-- Roles and access:
--   HR Head, HR Manager, HR Ops   → view + edit
--   NH / Network Head              → view only
--   MD, Admin, FSD                 → view + edit
--
-- Matches by role name (case-insensitive).  Safe to re-run.
begin;

insert into public.role_page_permissions (
  company_id, role_id, page_id, can_view, can_add, can_edit, created_at, updated_at
)
select
  r.company_id,
  r.id,
  p.id,
  true,
  false,
  -- Edit: everyone except NH / Network Head
  case
    when lower(r.name) like '%nh%'
      or lower(r.name) like '%network head%'
    then false
    else true
  end,
  now(),
  now()
from public.user_roles r
join public.app_pages p
  on p.company_id = r.company_id
 and p.code = 'location_integrity'
 and p.is_active = true
where r.is_active = true
  and (
       lower(r.name) like '%hr head%'
    or lower(r.name) like '%hr manager%'
    or lower(r.name) like '%hr ops%'
    or lower(r.name) like '%hr operations%'
    or lower(r.name) like '% nh'
    or lower(r.name) = 'nh'
    or lower(r.name) like '%network head%'
    or lower(r.name) like '% md'
    or lower(r.name) = 'md'
    or lower(r.name) like '%managing director%'
    or lower(r.name) like '%admin%'
    or lower(r.name) like '%fsd%'
    or lower(r.name) like '%full stack%'
  )
on conflict (company_id, role_id, page_id) do update
  set can_view  = true,
      can_edit  = excluded.can_edit,
      updated_at = now();

commit;
