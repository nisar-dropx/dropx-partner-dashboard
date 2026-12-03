import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
export async function testDeliveryReview(db,{id,company,station,owner,actor,source}){
 const sql=readFileSync('supabase/migrations/20261203092827_worked_id_delivery_review.sql','utf8');
 await db.exec(sql);await db.exec(sql);
 const date='2026-11-12',src=id(2400);
 await db.query("insert into cps_shipment_daily select (jsonb_populate_record(null::cps_shipment_daily,to_jsonb(s)||jsonb_build_object('id',$1::uuid,'work_date',$2::date,'total_delivery',3,'amazon_delivery',3))).* from cps_shipment_daily s where id=$3",[src,date,source]);
 const save=(decision,version)=>db.query('select save_workforce_worked_id_batch($1,$2,$3)',[company,actor,JSON.stringify([{workerId:owner,stationId:station,date,decision,version,reason:'Verified full delivery work with station manager',shares:[]}])]);
 await save('confirmed_work',0);
 let facts=(await db.query('select status,punch_count,in_time,work_minutes from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[owner,date])).rows;
 assert.equal(facts.length,1);assert.equal(facts[0].status,'P');assert.equal(facts[0].punch_count,0);assert.equal(facts[0].in_time,null);
 assert.equal((await db.query('select count(*) n from attendance_punches where account_id=$1 and punch_date=$2',[owner,date])).rows[0].n,0,'Never fabricate punches');
 await db.query("insert into attendance_daily(id,company_id,workforce_id,location_id,punch_date,status) values(gen_random_uuid(),$1,$2,$3,$4,'P')",[company,owner,station,date]);
 assert.equal((await db.query('select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[owner,date])).rows[0].n,1,'Late attendance cannot duplicate a reviewed day');
 await assert.rejects(save('confirmed_work',0),/Another reviewer/);
 await save('not_worked',1);
 assert.equal((await db.query('select count(*) n from workforce_payout_shipment_facts where id=$1',[src])).rows[0].n,0,'Incidental deliveries do not pay an absent person');
 await save('reopened',2);
 assert.equal((await db.query('select count(*) n from workforce_payout_shipment_facts where id=$1',[src])).rows[0].n,1);
 await db.query('delete from cps_shipment_daily where id=$1',[src]);
 await assert.rejects(save('confirmed_work',3),/mapped deliveries/);
 assert.equal((await db.query("select has_function_privilege('authenticated','public.worked_id_has_own_delivery(uuid,uuid,date)','execute') ok")).rows[0].ok,false);
 console.log('No-punch confirmation: one payable attendance fact, no invented punches, late attendance deduplication, low-count absence and reopen passed.');
}
