process.on('uncaughtException', e => { console.error(e.message, e.where ?? '', e.internalQuery ?? ''); process.exit(1); });
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const db = new PGlite();
await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create table companies(id uuid primary key);
create table stations(id uuid primary key, company_id uuid, station_code text, is_active boolean default true);
create table designations(id uuid primary key, company_id uuid, code text);
create table workforce(
  id uuid primary key, company_id uuid, full_name text, dropx_id text, designation_id uuid, location_id uuid,
  deleted_at timestamptz, is_active boolean, date_of_join date, last_working_date date, source_profile_id uuid,
  onboarding_status text, lifecycle_status text
);
create table workforce_payment_allocations(company_id uuid, workforce_id uuid, station_id uuid, status text, effective_from date, effective_to date);
create table field_executive_provider_mappings(
  company_id uuid, workforce_id uuid, contractor_id uuid, employee_id uuid, field_executive_id uuid,
  station_id uuid, status text, effective_from date, effective_to date, provider_id uuid, provider_member_id text, pay_type text
);
create table providers(id uuid primary key, company_id uuid, code text, name text);
create table cps_shipment_daily(company_id uuid, station_code text, work_date date, dropx_emp_code text, provider_employee_id text, client text, total_delivery numeric);
create table payment_adhoc_driver_rules(company_id uuid, reason_key text, label text, designation_codes text[], is_active boolean, sort_order int);
create function payment_vehicle_service_options(uuid, uuid, date) returns jsonb language sql as $$ select '[]'::jsonb $$;
`);

const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const C = id(1), S = id(2), HOME = id(3), DA = id(4), DCD = id(5), DR = id(6), ODCD = id(7);
const recent = id(10), stale = id(11), driver = id(12), outsider = id(13), nilMapped = id(14);
const paidMapped = id(15), pendingOnboard = id(16), mappedDropx = id(17), otherStationDa = id(18);
const boundary = id(19), allocated = id(21), leftEarly = id(22), futureJoin = id(23);
const amazon = id(20);

await db.exec(`
insert into companies values ('${C}');
insert into stations values ('${S}','${C}','KOZA',true), ('${HOME}','${C}','HOME',true);
insert into designations values
  ('${DA}','${C}','DA'), ('${DCD}','${C}','DCD'), ('${DR}','${C}','DR'), ('${ODCD}','${C}','ODCD');
insert into providers values ('${amazon}','${C}','amazon','Amazon');
insert into payment_adhoc_driver_rules values
  ('${C}','dcd_leave','DCD DA on leave',array['DCD','DA'],true,10),
  ('${C}','driver_leave','Driver on leave',array['DR'],true,20),
  ('${C}','vehicle_service','Vehicle service',array[]::text[],true,30);
insert into workforce(id,company_id,full_name,dropx_id,designation_id,location_id,is_active,date_of_join,onboarding_status,lifecycle_status) values
  ('${recent}','${C}','Recent DA','KOZA1001','${DA}','${S}',true,'2026-01-01','active','active'),
  ('${stale}','${C}','Stale DA','KOZA1002','${DA}','${S}',true,'2026-01-01','active','active'),
  ('${driver}','${C}','Station Driver','KOZA5289','${DR}','${S}',true,'2026-01-01','active','active'),
  ('${outsider}','${C}','Home DCD','HOME1','${DCD}','${HOME}',true,'2026-01-01','active','active'),
  ('${nilMapped}','${C}','NIL mapped DA','HOME2','${DA}','${HOME}',true,'2026-01-01','active','active'),
  ('${paidMapped}','${C}','Paid mapped DA','HOME3','${DA}','${HOME}',true,'2026-01-01','active','active'),
  ('${pendingOnboard}','${C}','Pending DA','KOZA1003','${DA}','${S}',true,'2026-01-01','pending','onboarding'),
  ('${mappedDropx}','${C}','Mapped DA','KOZA1004','${DA}','${S}',true,'2026-01-01','active','active'),
  ('${otherStationDa}','${C}','Other DA','KTUB1','${DA}','${HOME}',true,'2026-01-01','active','active'),
  ('${boundary}','${C}','Boundary DA','KOZA1005','${DA}','${S}',true,'2026-01-01','active','active'),
  ('${allocated}','${C}','Allocated DA','HOME4','${DA}','${HOME}',true,'2026-01-01','active','active'),
  ('${leftEarly}','${C}','Left DA','KOZA1006','${DA}','${S}',true,'2026-01-01','active','active'),
  ('${futureJoin}','${C}','Future DA','KOZA1007','${DA}','${S}',true,'2099-01-01','active','active');
update workforce set last_working_date = (now() at time zone 'Asia/Kolkata')::date - 1 where id='${leftEarly}';
`);

const day = (await db.query(`select (now() at time zone 'Asia/Kolkata')::date::text as day`)).rows[0].day;
await db.exec(`
insert into cps_shipment_daily values
  ('${C}','KOZA','${day}'::date - 1,'KOZA1001',null,'amazon',12),
  ('${C}','KOZA','${day}'::date - 8,'KOZA1002',null,'amazon',9),
  ('${C}','KOZA','${day}'::date - 2,'KOZA1003',null,'amazon',4),
  ('${C}','KOZA','${day}'::date - 3,null,'MEM3','amazon',7),
  ('${C}','KOZA','${day}'::date - 1,'HOME3',null,'amazon',5),
  ('${C}','KOZA','${day}'::date - 7,'KOZA1005',null,'amazon',6),
  ('${C}','KOZA','${day}'::date - 1,'HOME4',null,'amazon',8),
  ('${C}','KOZA','${day}'::date - 1,'KOZA1006',null,'amazon',3),
  ('${C}','KOZA','${day}'::date - 1,'KOZA1007',null,'amazon',3);
insert into field_executive_provider_mappings(company_id,workforce_id,station_id,status,effective_from,provider_id,provider_member_id,pay_type) values
  ('${C}','${nilMapped}','${S}','active','${day}'::date - 20,'${amazon}','MEM1','NIL'),
  ('${C}','${paidMapped}','${S}','active','${day}'::date - 20,'${amazon}','MEM2','PER_PACKET'),
  ('${C}','${mappedDropx}','${S}','active','${day}'::date - 20,'${amazon}','MEM3','PER_PACKET');
insert into workforce_payment_allocations values ('${C}','${allocated}','${S}','active','${day}'::date - 10, null);
`);

const previous = readFileSync(new URL('../supabase/migrations/20261225133500_fin_review_and_da_controls.sql', import.meta.url), 'utf8');
await db.exec(previous.slice(previous.indexOf('create or replace function public.fin_da_evidence'), previous.indexOf('-- Incomplete data can never count as an idle day.')));
const before = (await db.query('select adhoc_driver_request_context($1,$2,$3) data', [C, S, day])).rows[0].data;
const migration = readFileSync(new URL('../supabase/migrations/20270102170000_adhoc_driver_context_roster_speed.sql', import.meta.url), 'utf8');
await db.exec(migration);
await db.exec(migration);

const context = async (station = S, on = day) => (await db.query('select adhoc_driver_request_context($1,$2,$3) data', [C, station, on])).rows[0].data;
const after = await context();
const ids = rows => rows.people.map(p => p.dropx_id).sort();
assert.deepEqual(ids(after), ids(before), 'set-based directory must keep the previous eligible people');
assert.deepEqual(ids(after), ['HOME3', 'HOME4', 'KOZA1001', 'KOZA1004', 'KOZA1005', 'KOZA5289']);
assert.ok(ids(after).includes('KOZA1005'), 'DA with last delivery exactly 7 days ago stays eligible');
assert.ok(ids(after).includes('HOME4'), 'dated payment allocation keeps a cross-station DA eligible');
assert.ok(!ids(after).includes('KOZA1006'), 'person whose last working day already passed stays excluded');
assert.ok(!ids(after).includes('KOZA1007'), 'person who joins after the work date stays excluded');
assert.equal(after.reasons.length, 3);
assert.deepEqual(after.vehicles, []);
assert.ok(!ids(after).includes('KOZA1002'), 'DA with last delivery 8 days ago stays excluded');
assert.ok(!ids(after).includes('KOZA1003'), 'pending onboarding stays excluded');
assert.ok(!ids(after).includes('HOME2'), 'NIL-only mapping stays excluded');
assert.ok(!ids(after).includes('HOME1'), 'unmapped other-station DCD stays excluded');
assert.ok(ids(after).includes('KOZA5289'), 'station driver stays listed without delivery evidence');

const empty = await context(HOME);
assert.deepEqual(empty.people, [], 'a station with no recent DA/DCD deliveries and no driver returns an empty list');
assert.ok(!ids(empty).includes('KOZA1001'), 'KOZA DA is not listed at another station');

await db.exec('set role authenticated');
await assert.rejects(db.query('select public.adhoc_driver_request_context($1,$2,$3)', [C, S, day]), /permission denied/);
await db.exec('reset role');

console.log('PASS: Adhoc Driver directory rewrite applied twice; KOZA-style eligibility, NIL mapping, stale evidence and grants');
await db.close();
