import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
export async function testCrossLocationPresent(db,{id,company,station,owner,actor,source}) {
 const sql=readFileSync('supabase/migrations/20261204102821_worked_id_cross_location_other_present.sql','utf8');
 await db.exec(sql);await db.exec(sql);
 const worker=id(4201),otherOwner=id(4202),otherStation=id(4203),src=id(4204),date='2026-11-25';
 await db.query("insert into stations select (jsonb_populate_record(null::stations,to_jsonb(s)||jsonb_build_object('id',$1::uuid,'station_code','OTHER-LOCATION'))).* from stations s where id=$2",[otherStation,station]);
 for(const [w,code,st] of [[worker,'TEST-PRESENT',station],[otherOwner,'TEST-CROSS-SOURCE',otherStation]]) {
  await db.query("insert into workforce select (jsonb_populate_record(null::workforce,to_jsonb(w)||jsonb_build_object('id',$1::uuid,'dropx_id',$2::text))).* from workforce w where id=$3",[w,code,owner]);
  await db.query("insert into field_executive_provider_mappings select (jsonb_populate_record(null::field_executive_provider_mappings,to_jsonb(m)||jsonb_build_object('id',gen_random_uuid(),'workforce_id',$1::uuid,'provider_member_id',$2::text,'station_id',$3::uuid))).* from field_executive_provider_mappings m where workforce_id=$4 limit 1",[w,code,st,owner]);
 }
 await db.query("insert into attendance_punches(id,company_id,account_id,location_id,punch_date,source) values(gen_random_uuid(),$1,$2,$3,$4,'biometric')",[company,worker,station,date]);
 const entry=(decision,version)=>({workerId:worker,stationId:station,date,decision,version,reason:'Verified other station duties with supervisor',shares:[]});
 const save=e=>db.query('select save_workforce_worked_id_batch($1,$2,$3)',[company,actor,JSON.stringify([e])]);
 await assert.rejects(save({...entry('other_present',0),reason:''}),/reason/);
 await assert.rejects(save(entry('confirmed_work',0)),/mapped deliveries/);
 await save(entry('other_present',0));
 const review=(await db.query('select decision,reason from workforce_worked_id_reviews where workforce_id=$1 and work_date=$2',[worker,date])).rows[0];
 assert.equal(review.decision,'confirmed_work');assert.match(review.reason,/Other - Mark Present:/);
 const facts=(await db.query('select status from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[worker,date])).rows;
 assert.equal(facts.length,1);assert.equal(facts[0].status,'P');
 await assert.rejects(save(entry('other_present',0)),/Another reviewer/);
 await save(entry('reopened',1));
 await assert.rejects(save(entry('confirmed_work',2)),/mapped deliveries/,'Other override must not leak to the next decision');
 await db.query("insert into cps_shipment_daily select (jsonb_populate_record(null::cps_shipment_daily,to_jsonb(s)||jsonb_build_object('id',$1::uuid,'work_date',$2::date,'station_code','OTHER-LOCATION','provider_employee_id','TEST-CROSS-SOURCE','total_delivery',3,'amazon_delivery',3))).* from cps_shipment_daily s where id=$3",[src,date,source]);
 const counts=(await db.query('select worked_id_counts(to_jsonb(s)) c from cps_shipment_daily s where id=$1',[src])).rows[0].c;
 const shared={...entry('worked',2),shares:[{source_shipment_id:src,source_counts:counts,quantities:counts,owner_worked:true}]};
 await save(shared);
 assert.equal((await db.query('select source_shipment_id from workforce_worked_id_shares where review_id=(select id from workforce_worked_id_reviews where workforce_id=$1 and work_date=$2)',[worker,date])).rows[0].source_shipment_id,src);
 assert.equal((await db.query('select station_code from cps_shipment_daily where id=$1',[src])).rows[0].station_code,'OTHER-LOCATION','Raw source remains at actual reporting station');
 const before=await db.query('select count(*) n from workforce_worked_id_events');
 await assert.rejects(save({...shared,version:3,shares:[{...shared.shares[0],quantities:{...counts,total_delivery:4}}]}),/exceeds/);
 assert.deepEqual((await db.query('select count(*) n from workforce_worked_id_events')).rows,before.rows,'Failed saves are atomic');
 assert.equal((await db.query("select has_function_privilege('authenticated','public.save_workforce_worked_id_batch(uuid,uuid,jsonb)','execute') ok")).rows[0].ok,false);
 console.log('Other Present and cross-location source: required remarks, one Present fact, stale checks, context reset, original-source preservation, conservation and private RPC passed.');
}
