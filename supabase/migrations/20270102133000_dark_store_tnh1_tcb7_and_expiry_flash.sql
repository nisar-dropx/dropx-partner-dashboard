-- Add Kanpur TNH1 and Chennai TCB7 to PPI / inbound store config.
-- Grocery Central getStores (2027-01-02): TNH1=DU-AA-1500, TCB7=DU-AA-31.

insert into public.ds_store_config
  (company_id, station_id, station_code, amazon_store_id, warehouse_id, store_family, region_code, store_type)
values
  ('43866344-b550-4e8a-9a2d-9d23f3d8a997', 'c707ef13-ba06-44aa-8caf-132f1a20deb0', 'TNH1', 'DU-AA-1500', 'TNH1', 'HDNI', 'eu-south-2', 'KISAN'),
  ('43866344-b550-4e8a-9a2d-9d23f3d8a997', '52fbc3d6-11a0-448c-a14d-d5b2f2793c11', 'TCB7', 'DU-AA-31',   'TCB7', 'HDNI', 'eu-south-2', 'KISAN')
on conflict (company_id, station_code) do update set
  station_id = excluded.station_id,
  amazon_store_id = excluded.amazon_store_id,
  warehouse_id = excluded.warehouse_id,
  store_family = excluded.store_family,
  region_code = excluded.region_code,
  store_type = excluded.store_type,
  is_active = true,
  updated_at = now();

insert into public.ds_message_types (code, label, description) values
  ('expiry_removed_flash', 'Expiry still on shelf', '06:00-10:00 IST Grocery Central expiration rows that are still in a bin')
on conflict (code) do nothing;

insert into public.ds_message_policies (
  company_id, message_type, urgency, frequency, cooldown_minutes, threshold_seconds, enabled, version
) values
  ('43866344-b550-4e8a-9a2d-9d23f3d8a997', 'expiry_removed_flash', 'high', 'immediate', 0, null, true, 1)
on conflict (company_id, message_type) do nothing;
