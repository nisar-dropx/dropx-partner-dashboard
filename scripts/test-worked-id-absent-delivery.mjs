import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
export async function testAbsentDelivery(db,{id,company,station,worker,owner,actor,source,share}){
 const sql=readFileSync('supabase/migrations/20261203081409_worked_id_absent_delivery_exclusion.sql','utf8');await db.exec(sql);await db.exec(sql);
 const production=readFileSync('supabase/migrations/20261203081951_worked_id_absent_production_projection.sql','utf8');await db.exec(production);await db.exec(production);
 const date='2026-11-10',src=id(2300);
 for(const w of [worker,owner]){
  await db.query("insert into attendance_punches(id,company_id,account_id,location_id,punch_date,source) values(gen_random_uuid(),$1,$2,$3,$4,'biometric')",[company,w,station,date]);
  await db.query("insert into attendance_daily(id,company_id,workforce_id,location_id,punch_date,status,work_minutes) values(gen_random_uuid(),$1,$2,$3,$4,'P',480)",[company,w,station,date]);
 }
 await db.query("insert into cps_shipment_daily select (jsonb_populate_record(null::cps_shipment_daily,to_jsonb(s)||jsonb_build_object('id',$1::uuid,'work_date',$2::date))).* from cps_shipment_daily s where id=$3",[src,date,source]);
 const save=(w,decision,version,shares=[])=>db.query('select save_workforce_worked_id_batch($1,$2,$3)',[company,actor,JSON.stringify([{workerId:w,stationId:station,date,decision,version,reason:'Verified actual worker for the day',shares}])]);
 await save(owner,'not_worked',0);
 await db.query('insert into workforce_custom_production_inputs(id,company_id,workforce_id,station_id,work_date,units) values($1,$2,$3,$4,$5,20)',[id(2301),company,owner,station,date]);
 assert.equal((await db.query('select count(*) n from workforce_payout_production_facts where id=$1',[id(2301)])).rows[0].n,0,'Manual production cannot reintroduce absent-day earnings');
 assert.equal((await db.query('select count(*) n from workforce_payout_shipment_facts where id=$1',[src])).rows[0].n,0,'Absent owner receives no raw delivery earnings');
 assert.equal((await db.query('select total_delivery from cps_shipment_daily where id=$1',[src])).rows[0].total_delivery,'100','Source evidence remains available');
 assert.equal((await db.query('select status from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[owner,date])).rows[0].status,'A');
 await db.query('update cps_shipment_daily set total_delivery=110,amazon_delivery=110 where id=$1',[src]);
 assert.equal((await db.query('select count(*) n from workforce_payout_shipment_facts where id=$1',[src])).rows[0].n,0,'A later import must not restore absent earnings');
 await db.query('update cps_shipment_daily set total_delivery=100,amazon_delivery=100 where id=$1',[src]);
 await db.query('delete from workforce_custom_production_inputs where id=$1',[id(2301)]);
 await save(worker,'worked',0,[{...share(100,120,false),source_shipment_id:src}]);
 const facts=(await db.query('select provider_employee_id,total_delivery from workforce_payout_shipment_facts where work_date=$1',[date])).rows;
 assert.equal(facts.length,1);assert.equal(facts[0].provider_employee_id,'BORROWER');assert.equal(facts[0].total_delivery,'100');
 await save(worker,'reopened',1);
 await db.query('insert into workforce_custom_production_inputs(id,company_id,workforce_id,station_id,work_date,units) values($1,$2,$3,$4,$5,20)',[id(2301),company,owner,station,date]);
 assert.equal((await db.query('select count(*) n from workforce_payout_shipment_facts where work_date=$1',[date])).rows[0].n,0,'Reopening recipient does not pay an explicitly absent owner');
 await save(owner,'reopened',1);
 assert.equal((await db.query('select count(*) n from workforce_payout_production_facts where id=$1',[id(2301)])).rows[0].n,1);
 assert.equal((await db.query('select total_delivery from workforce_payout_shipment_facts where id=$1',[src])).rows[0].total_delivery,'100','Explicit reopen restores prior evidence');
 console.log('Absent payroll excludes deliveries, preserves raw evidence, reallocates once and reopens reversibly.');
}
