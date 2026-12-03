import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
await db.exec('create role service_role;create role anon;create role authenticated;');
const schema=JSON.parse(readFileSync('scripts/fixtures/worked-id-schema.json','utf8'));
for(const table of ['stations','attendance_punches','cps_shipment_daily','field_executive_provider_mappings','providers','payment_method_components']){
 const columns=schema.filter(c=>c.table_name===table).map(c=>`"${c.column_name}" ${c.udt_name.startsWith('_')?c.udt_name.slice(1)+'[]':c.udt_name}`);
 await db.exec(`create table ${table}(${columns.join(',')});`);
}
await db.exec('create table payment_methods(id uuid,name text);');
const sql=readFileSync('supabase/migrations/20261203120723_worked_id_read_snapshot.sql','utf8');await db.exec(sql);await db.exec(sql);
const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`,company=id(1),other=id(2),station=id(3),outside=id(4),worker=id(5),alias=id(6);
await db.query('insert into stations(id,company_id,station_code) values($1,$2,\'X\'),($3,$2,\'Y\'),($4,$5,\'X\')',[station,company,outside,id(7),other]);
for(const [n,c,loc,account,date,source] of [[10,company,station,worker,'2026-11-01','biometric'],[11,company,outside,alias,'2026-11-01','biometric'],[12,company,null,alias,'2026-11-02','biometric'],[13,other,station,worker,'2026-11-01','biometric'],[14,company,station,worker,'2026-10-31','biometric'],[15,company,station,worker,'2026-11-01','manual']])
 await db.query('insert into attendance_punches(id,company_id,location_id,account_id,punch_date,source) values($1,$2,$3,$4,$5,$6)',[id(n),c,loc,account,date,source]);
for(const [n,c,st,member,qty] of [[20,company,'X','00123',0],[21,company,'Y','00123',8],[22,company,null,'00123',2],[23,other,'X','00123',9],[24,company,'Y','OTHER',3]])
 await db.query('insert into cps_shipment_daily(id,company_id,station_code,provider_employee_id,work_date,total_delivery,c_return) values($1,$2,$3,$4,\'2026-11-01\',$5,2)',[id(n),c,st,member,qty]);
await db.query('insert into payment_methods values($1,\'MG Per Day\');',[id(30)]);
await db.query('insert into providers(id,code,name) values($1,\'AMZ\',\'Amazon\')',[id(31)]);
await db.query('insert into payment_method_components(id,payment_method_id,component_code,is_active) values($1,$2,\'MG\',true)',[id(32),id(30)]);
for(const [n,c,start,end,status] of [[40,company,'2026-10-01',null,'active'],[41,company,'2026-11-01','2026-11-15','closed'],[42,company,'2026-10-01','2026-10-31','closed'],[43,company,'2026-11-01',null,'cancelled'],[44,other,'2026-11-01',null,'active']])
 await db.query('insert into field_executive_provider_mappings(id,company_id,station_id,workforce_id,provider_member_id,payment_method_id,provider_id,effective_from,effective_to,status) values($1,$2,$3,$4,\'00123\',$5,$6,$7,$8,$9)',[id(n),c,station,worker,id(30),id(31),start,end,status]);
const result=(await db.query('select worked_id_read_snapshot($1,\'2026-11-01\',\'2026-11-30\',$2) data',[company,[station]])).rows[0].data;
assert.deepEqual(result.punches.map(p=>p.id),[id(10)]);
assert.deepEqual(result.shipments.map(p=>p.id),[id(20)]);assert.equal(result.shipments[0].c_return,2,'Pickup-only source retained');
assert.deepEqual(result.mappings.map(p=>p.id),[id(40),id(41)]);assert.equal(result.mappings[0].payment_methods.payment_method_components[0].component_code,'MG');assert.equal(result.mappings[0].providers.code,'AMZ');
const extra=(await db.query('select worked_id_outside_evidence($1,\'2026-11-01\',\'2026-11-30\',$2,$3,$4) data',[company,[station],['00123'],[worker,alias]])).rows[0].data;
assert.deepEqual(extra.punches.map(p=>p.id),[id(11),id(12)],'Parent/XPT and null-location punches retained without duplicates');
assert.deepEqual(extra.shipments.map(p=>p.total_delivery),[8,2],'Cross-station same-ID evidence only');
for(const role of ['anon','authenticated'])for(const fn of ['worked_id_read_snapshot(uuid,date,date,uuid[])','worked_id_outside_evidence(uuid,date,date,uuid[],text[],uuid[])'])assert.equal((await db.query('select has_function_privilege($1,$2,\'EXECUTE\') allowed',[role,fn])).rows[0].allowed,false);
await assert.rejects(db.query('select worked_id_read_snapshot($1,\'2026-11-01\',\'2026-11-30\',\'{}\')',[company]),/Invalid review period/);
console.log('PASS snapshot: date-effective mappings, company/station boundaries, biometric-only punches, parent/XPT/null-location evidence, pickup-only records and private function grants.');await db.close();
