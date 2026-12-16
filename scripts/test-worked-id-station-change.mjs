import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

export async function stationChange(db,{company,actor,id,station,provider,owner}){
 const worker=id(5700),target=id(5701),mapping=id(5702);
 const day="(now() at time zone 'Asia/Kolkata')::date";
 const original=readFileSync('supabase/migrations/20261005160446_provider_mapping_finalized_payout_period_guard.sql','utf8');
 const start=original.lastIndexOf('create or replace function public.workforce_replace_joining_mapping(');
 const end=original.indexOf('revoke all on function public.workforce_replace_joining_mapping(',start);
 assert.ok(start>=0&&end>start);
 await db.exec(`
   create table if not exists workforce_reviewed_attendance_values(company_id uuid,workforce_id uuid,effective_to date);
   create table if not exists workforce_joining_events(company_id uuid,workforce_id uuid,event_code text,actor_id uuid,actor_name text,details jsonb);

   create function workforce_rebase_payment_policy_location(uuid,uuid,uuid,uuid,date) returns void language sql as 'select null::void';
   create function workforce_save_joining_mapping(uuid,uuid,uuid,uuid,text,jsonb,uuid[],text) returns void language plpgsql as $$
   begin
     insert into public.field_executive_provider_mappings select (jsonb_populate_record(null::public.field_executive_provider_mappings,$6||jsonb_build_object('id',gen_random_uuid(),'created_at',now()))).*;
     update public.workforce set location_id=($6->>'station_id')::uuid where id=$3;
   end $$;
   ${original.slice(start,end)}
 `);
 await db.query("insert into stations(id,company_id,station_code,provider_id,is_active) values($1,$2,'NEW',$3,true)",[target,company,provider]);
 await db.query(`insert into workforce select (jsonb_populate_record(null::workforce,to_jsonb(w)||jsonb_build_object('id',$1::uuid,'location_id',$2::uuid,'migration_state','canonical','date_of_join',${day}-5,'dropx_id','MOVE'))).* from workforce w where id=$3`,[worker,station,owner]);
 await db.query(`insert into field_executive_provider_mappings select (jsonb_populate_record(null::field_executive_provider_mappings,to_jsonb(m)||jsonb_build_object('id',$1::uuid,'workforce_id',$2::uuid,'provider_member_id','MOVE-ID','station_id',$3::uuid,'effective_from',${day}-5,'updated_at',now(),'effective_to',null,'status','active'))).* from field_executive_provider_mappings m where workforce_id=$4 limit 1`,[mapping,worker,station,owner]);
 await db.query(`insert into attendance_punches(id,company_id,account_id,location_id,punch_date,source) values(gen_random_uuid(),$1,$2,$3,${day},'biometric')`,[company,worker,target]);
 const change=sites=>db.query(`select correct_worked_id_station($1,$2,$3,$4,(select updated_at from field_executive_provider_mappings where id=$4),$5,$6,${day},'Onboarding location corrected',$7)`,[company,actor,worker,mapping,station,target,sites]);
 await assert.rejects(change([station]),/Profile, station/);
 await db.query(`insert into workforce_payout_payment_items(id,company_id,workforce_id,status,period_start,period_end) values(gen_random_uuid(),$1,$2,'paid',${day},${day})`,[company,worker]);
 await assert.rejects(change([station,target]),/Payment lock/);
 await db.query('delete from workforce_payout_payment_items where workforce_id=$1',[worker]);
 await db.query(`insert into provider_member_nil_maps(company_id,station_id,provider_id,provider_member_id,effective_from) values($1,$2,$3,'MOVE-ID',${day})`,[company,target,provider]);
 await assert.rejects(change([station,target]),/Nill Map/);
 await db.exec("delete from provider_member_nil_maps where provider_member_id='MOVE-ID'");
 await change([station,target]);
 const {rows}=await db.query("select status,station_id,payment_values from field_executive_provider_mappings where workforce_id=$1 order by effective_from",[worker]);
 assert.deepEqual(rows.map(r=>[r.status,r.station_id]),[['closed',station],['active',target]]);
 assert.deepEqual(rows[0].payment_values,rows[1].payment_values);
 await assert.rejects(change([station,target]),/Profile, station/);
 const result=await db.query(`select worked_id_station_checks($1,${day},${day},$2) flags`,[company,[station,target]]);
 assert.equal(result.rows[0].flags.some(x=>x.worker===worker),false);
 console.log("Station move passed with the existing replacement routine, mocked publication and profile dependencies, scope, locks, Nill Map, replay, rate preservation and cleared flag.");
}
