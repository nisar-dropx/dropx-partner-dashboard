begin;
alter table public.business_document_records drop constraint if exists business_document_records_status_check;
alter table public.business_document_records add constraint business_document_records_status_check
 check(status in ('pending','active','expired','replaced','inactive'));
-- is_active remains the existing Trash lifecycle flag. Inactive documents retain
-- their files and expiry dates and can be reactivated from the register.
commit;
