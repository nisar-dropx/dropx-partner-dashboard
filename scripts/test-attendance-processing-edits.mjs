import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

export async function testAttendanceProcessingEdits(db,{company,station,user,rows}) {
 await db.query("update field_executive_provider_mappings set effective_to=null where company_id=$1 and workforce_id=$2 and station_id=$3",[company,rows[0].workforce_id,station]);
 const ledger=readFileSync('supabase/migrations/20261009112849_workforce_payout_bank_payment_ledger.sql','utf8');
 const functionSql=name=>{const start=ledger.indexOf('create or replace function public.'+name+'(');return ledger.slice(start,ledger.indexOf('$function$;',start)+12);};
 await db.exec(`create or replace function workforce_payout_payment_is_processing(uuid,uuid,date,date) returns boolean language sql as 'select true';`);
 await db.exec(functionSql('workforce_assert_payout_not_processing'));
 await db.exec(functionSql('guard_workforce_payout_source_during_bank_processing'));
 await db.exec(`create trigger test_attendance_processing before insert or update or delete on workforce_payout_attendance_values
 for each row execute function guard_workforce_payout_source_during_bank_processing('company_id','workforce_id','effective_from','effective_to');
 create trigger test_additions_processing before insert or update or delete on workforce_additional_payment_values
 for each row execute function guard_workforce_payout_source_during_bank_processing('company_id','workforce_id','effective_from','effective_to');
 create table workforce_manual_attendance_exclusions(company_id uuid,period_start date,period_end date,reason text,created_at timestamptz default now(),primary key(company_id,period_start));
 insert into workforce_manual_attendance_exclusions values('${company}','2026-09-01','2026-09-30','Old attendance excluded',now());
 insert into workforce_manual_attendance_exclusions values('43866344-b550-4e8a-9a2d-9d23f3d8a997','2026-11-01','2026-11-30','November excluded',now());
 create or replace function workforce_manual_attendance_allowed(c uuid,d date) returns boolean language sql as $$select not exists(select 1 from public.workforce_manual_attendance_exclusions where company_id=c and d between period_start and period_end)$$;`);
 // Match deployed parameter names for CREATE OR REPLACE.
 await db.exec(`drop function workforce_manual_attendance_allowed(uuid,date);
 create function workforce_manual_attendance_allowed(p_company uuid,p_date date) returns boolean language sql as $$select not exists(select 1 from public.workforce_manual_attendance_exclusions where company_id=p_company and p_date between period_start and period_end)$$;
 create view workforce_reviewed_attendance_values with(security_invoker=true) as select * from workforce_payout_attendance_values a where workforce_manual_attendance_allowed(a.company_id,a.effective_from);
 create view workforce_reviewed_attendance_overrides with(security_invoker=true) as select * from workforce_payout_attendance_overrides a where workforce_manual_attendance_allowed(a.company_id,a.work_date);`);
 const apply=(sha,entries)=>db.query('select workforce_apply_payout_import($1,$2,$3,$4,$5,$6,$7,$8)',[company,'2026-09-01','2026-09-30','attendance.csv',sha.repeat(32),JSON.stringify(entries),user,[station]]);
 const attendance={...rows[0],row_number:2,numeric_value:31};
 await assert.rejects(apply('f1',[attendance]),/Payment Processing is active/);
 const oldBatch=(await db.query('select source_batch_id from workforce_payout_attendance_values where workforce_id=$1 limit 1',[attendance.workforce_id])).rows[0].source_batch_id;
 const sql=readFileSync('supabase/migrations/20261205083242_attendance_edits_during_processing.sql','utf8');
 await db.exec(sql);
 const cutoff=(await db.query("select new_edits_from from workforce_manual_attendance_exclusions where company_id='43866344-b550-4e8a-9a2d-9d23f3d8a997'")).rows[0].new_edits_from;
 await db.exec(sql);
 assert.equal(String((await db.query("select new_edits_from from workforce_manual_attendance_exclusions where company_id='43866344-b550-4e8a-9a2d-9d23f3d8a997'")).rows[0].new_edits_from),String(cutoff),'Rerunning cannot change which old uploads are excluded');
 await db.query('update workforce_manual_attendance_exclusions set new_edits_from=clock_timestamp() where company_id=$1',[company]);
 assert.equal((await db.query('select workforce_manual_attendance_row_allowed($1,$2,$3) ok',[company,'2026-09-01',oldBatch])).rows[0].ok,false);
 await apply('f1',[attendance]);
 const fresh=(await db.query('select source_batch_id,quantity from workforce_reviewed_attendance_values where workforce_id=$1',[attendance.workforce_id])).rows[0];
 assert.equal(Number(fresh.quantity),31);assert.notEqual(fresh.source_batch_id,oldBatch);
 assert.equal((await db.query('select workforce_manual_attendance_row_allowed($1,$2,$3) ok',[company,'2026-09-01',oldBatch])).rows[0].ok,false,'A new edit must not revive another old batch');
 assert.equal((await db.query('select workforce_manual_attendance_allowed($1,$2) ok',[company,'2026-10-01'])).rows[0].ok,true,'Other months remain enabled');
 await apply('f2',[{...attendance,numeric_value:32}]);
 assert.equal(Number((await db.query('select quantity from workforce_reviewed_attendance_values where workforce_id=$1',[attendance.workforce_id])).rows[0].quantity),32);
 await assert.rejects(apply('f3',[{...rows[3],row_number:2,numeric_value:100}]),/Payment Processing is active/,'Non-attendance source guards remain');
 await assert.rejects(db.query('select workforce_assert_payout_not_processing($1,$2,$3,$4)',[company,attendance.workforce_id,'2026-09-01','2026-09-30']),/Payment Processing is active/,'Bank/publication assertions remain intact');
 assert.equal((await db.query("select has_function_privilege('authenticated','workforce_manual_attendance_row_allowed(uuid,date,uuid)','execute') ok")).rows[0].ok,false);
 console.log('Attendance edits: real importer accepts new corrections during processing; old excluded batches stay ignored, repeatable migration, all-month policy, other source/bank guards and private access passed.');
}
