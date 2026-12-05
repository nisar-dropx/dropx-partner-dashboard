import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
export async function testRelativePayoutImport(db,{company,station,user,rows}) {
 await db.exec(`create or replace function public.workforce_manual_attendance_allowed(uuid,date) returns boolean language sql as 'select true';
 create or replace function public.workforce_advance_recovery_snapshot_hash(c uuid,ps date,pe date) returns text language sql as $$select md5(coalesce((select jsonb_agg(to_jsonb(b) order by id)::text from public.workforce_payout_import_batches b where company_id=c),'[]'))$$;
 create or replace function public.workforce_apply_payout_import_with_review_reopen(uuid,date,date,text,text,jsonb,uuid,uuid[]) returns uuid language sql as $$select public.workforce_apply_payout_import($1,$2,$3,$4,$5,$6,$7,$8)$$;`);
 const sql=readFileSync('supabase/migrations/20261205053025_payout_relative_input_actions.sql','utf8');await db.exec(sql);await db.exec(sql);
 const hash=async()=>(await db.query('select workforce_advance_recovery_snapshot_hash($1,$2,$3) h',[company,'2026-09-01','2026-09-30'])).rows[0].h;
 const save=(sha,entries,version,allowed=[station])=>db.query('select workforce_apply_relative_payout_import($1,$2,$3,$4,$5,$6,$7,$8,$9)',[company,'2026-09-01','2026-09-30','relative.csv',sha.repeat(32),JSON.stringify(entries),user,allowed,version]);
 const entry=(action,previous,entered,result)=>({...rows[3],row_number:2,requested_action:action,previous_value:previous,entered_value:entered,numeric_value:result});
 const firstHash=await hash();await save('e1',[entry('ADDITION',1400,100,1500)],firstHash);
 const audit=(await db.query('select action,previous_value,entered_value,resulting_value from workforce_payout_input_action_events')).rows[0];
 assert.equal(audit.action,'ADDITION');assert.equal(Number(audit.previous_value),1400);assert.equal(Number(audit.resulting_value),1500);
 await assert.rejects(save('e1',[entry('ADDITION',1400,100,1500)],firstHash),/changed after validation/,'Stale retries cannot add twice');
 await save('e2',[entry('REDUCTION',1500,200,1300)],await hash());
 const events=async()=>Number((await db.query('select count(*) n from workforce_payout_input_action_events')).rows[0].n);
 assert.equal(await events(),2);
 await assert.rejects(save('e3',[entry('REDUCTION',1300,1400,-100)],await hash()),/Invalid before/);
 await assert.rejects(save('e4',[entry('ADDITION',1300,100,1500)],await hash()),/Invalid before/);
 await assert.rejects(save('e5',[entry('ADDITION',1300,100,1400)],await hash(),[]),/location|scope|access/i);
 assert.equal(await events(),2,'Invalid and inaccessible changes leave no action audit');
 const newField=(await db.query("insert into workforce_additional_payment_fields select (jsonb_populate_record(null::workforce_additional_payment_fields,to_jsonb(f)||jsonb_build_object('id',gen_random_uuid(),'code','EMPTY_BONUS','name','Empty bonus'))).* from workforce_additional_payment_fields f where id=$1 returning id",[rows[3].additional_payment_field_id])).rows[0].id;
 await save('e6',[{...entry('ADDITION',0,500,500),field_code:'EMPTY_BONUS',additional_payment_field_id:newField}],await hash());
 assert.equal(Number((await db.query('select final_amount from workforce_additional_payment_values where additional_payment_field_id=$1',[newField])).rows[0].final_amount),500,'Addition creates an absent field from zero');
 assert.equal(Number((await db.query('select final_amount from workforce_additional_payment_values where additional_payment_field_id=$1',[rows[3].additional_payment_field_id])).rows[0].final_amount),1300);
 assert.equal((await db.query("select has_function_privilege('authenticated','public.workforce_apply_relative_payout_import(uuid,date,date,text,text,jsonb,uuid,uuid[],text)','execute') ok")).rows[0].ok,false);
 assert.equal((await db.query("select has_table_privilege('service_role','public.workforce_payout_input_action_events','UPDATE') ok")).rows[0].ok,false);
 console.log('Relative payout actions: actual importer writes, before/after audit, repeat prevention, stale state, negative/mismatched result, location scope and private access passed.');
}
