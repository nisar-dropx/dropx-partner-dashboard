-- Grant location_integrity page permission to designated roles.
--
-- Roles and access:
--   HR Head, HR Executive (and department variants)  → view + edit
--   National Head (and department variants)           → view only
--   Managing Partner, Full Stack Developer, Owner     → view + edit
--
-- Explicitly excluded: Business Head, Head Operations- Last Mile,
--   Head of Operations, and any other ops/cluster roles.
--
-- Uses exact role names to avoid over-matching.  Safe to re-run.
begin;

-- Grant to view+edit roles
insert into public.role_page_permissions (
  company_id, role_id, page_id, can_view, can_add, can_edit, created_at, updated_at
)
select r.company_id, r.id, p.id, true, false, true, now(), now()
from public.user_roles r
join public.app_pages p
  on p.company_id = r.company_id
 and p.code = 'location_integrity'
 and p.is_active = true
where r.is_active = true
  and r.name in (
    'HR Head',
    'HR Executive',
    'HR Manager',
    'Operations · HR Head',
    'Operations · HR Executive',
    'Finance · HR Head',
    'Finance · HR Executive',
    'Tech · HR Head',
    'Workforce · HR Head',
    'Managing Partner',
    'Full Stack Developer',
    'Owner'
  )
on conflict (company_id, role_id, page_id) do update
  set can_view = true, can_edit = true, updated_at = now();

-- Grant to view-only roles (National Head variants)
insert into public.role_page_permissions (
  company_id, role_id, page_id, can_view, can_add, can_edit, created_at, updated_at
)
select r.company_id, r.id, p.id, true, false, false, now(), now()
from public.user_roles r
join public.app_pages p
  on p.company_id = r.company_id
 and p.code = 'location_integrity'
 and p.is_active = true
where r.is_active = true
  and r.name in (
    'National Head',
    'Operations · National Head',
    'Finance · National Head'
  )
on conflict (company_id, role_id, page_id) do update
  set can_view = true, can_edit = false, updated_at = now();

-- Revoke from roles that should NOT have access
delete from public.role_page_permissions
where page_id in (
  select id from public.app_pages where code = 'location_integrity'
)
and role_id in (
  select id from public.user_roles
  where name in (
    'Business Head',
    'Head Operations- Last Mile',
    'Head of Operations',
    'Cluster Manager',
    'Station Manager'
  )
);

commit;
