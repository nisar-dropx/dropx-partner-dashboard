begin;
alter table public.fleet_challans add column if not exists official_pdf_file_id text;
alter table public.fleet_challans add column if not exists official_pdf_file_name text;
alter table public.fleet_challans add column if not exists official_pdf_added_at timestamptz;
-- Do not classify old camera photos or generic evidence as an official challan.
create or replace view public.fleet_challan_recovery_scope with(security_invoker=true) as
 select k.*,c.recovery_station_codes,c.incident_station_code,c.offense_date,c.drive_file_id,c.drive_mime_type,
 c.payment_status,c.official_pdf_file_id from fleet_challan_recovery_cases k join fleet_challans c on c.company_id=k.company_id and c.id=k.challan_id;
revoke all on public.fleet_challan_recovery_scope from public,anon,authenticated;
grant select on public.fleet_challan_recovery_scope to service_role;
create or replace function public.fleet_challan_attach_official_pdf_v1(p_company uuid,p_challan uuid,p_user uuid,p_name text,p_file text,p_filename text,p_expected timestamptz)
returns void language plpgsql set search_path=public as $$
declare c fleet_challans;
begin
 select * into c from fleet_challans where company_id=p_company and id=p_challan for update;
 if not found then raise exception 'Challan not found.'; end if;
 if c.updated_at is distinct from p_expected then raise exception 'This challan changed. Reload before uploading.'; end if;
 if p_file is null or p_file !~ '^[A-Za-z0-9_-]{10,200}$' or nullif(btrim(p_filename),'') is null then raise exception 'Valid PDF attachment required.'; end if;
 update fleet_challans set official_pdf_file_id=p_file,official_pdf_file_name=left(p_filename,180),official_pdf_added_at=now(),updated_at=now() where id=c.id;
 insert into fleet_challan_events(company_id,challan_id,action,actor_id,actor_name,note,metadata)
 values(p_company,c.id,'official_pdf_attached',p_user,p_name,'Original government challan PDF attached.',jsonb_build_object('previous_file',c.official_pdf_file_id,'file',p_file,'filename',left(p_filename,180)));
end;$$;
revoke all on function public.fleet_challan_attach_official_pdf_v1(uuid,uuid,uuid,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.fleet_challan_attach_official_pdf_v1(uuid,uuid,uuid,text,text,text,timestamptz) to service_role;
commit;
