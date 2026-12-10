-- Grant is_master_owner to tech@dropxlogistics.com (Full Stack Developer / tech lead).
-- This gives full dashboard access equivalent to the company master owner,
-- without hardcoding the email in application code.
begin;

update public.profiles
set is_master_owner = true
where lower(trim(email)) = 'tech@dropxlogistics.com'
  and is_active = true;

commit;
