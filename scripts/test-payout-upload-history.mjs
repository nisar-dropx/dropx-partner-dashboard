import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export async function testPayoutUploadHistory(db, { company, station, user, rows }) {
  await db.exec(`create table if not exists public.profiles(id uuid primary key,company_id uuid,full_name text);
    create or replace function workforce_payout_payment_is_processing(uuid,uuid,date,date) returns boolean language sql as 'select false';
    create table test_upload_refresh_events(worker uuid,station uuid,from_date date,to_date date);
    create or replace function enqueue_workforce_payout_dependency_refresh(uuid,uuid,uuid,date,date,uuid) returns integer language plpgsql as $$begin
      insert into public.test_upload_refresh_events values($2,$3,$4,$5);return 1;end$$;
    update workforce_payroll_runs set status='draft';`);
  await db.query('insert into profiles values($1,$2,$3)', [user, company, 'Upload Operator']);
  const sql = readFileSync('supabase/migrations/20261206125227_payout_upload_history_revoke.sql', 'utf8');
  await db.exec(sql); await db.exec(sql);
  const replaySql=readFileSync('supabase/migrations/20261206125803_excluded_attendance_reupload.sql','utf8');
  await db.exec(replaySql);await db.exec(replaySql);
  let counter = 1000;
  const save = async entries => (await db.query(`select workforce_apply_payout_import($1,'2026-09-01','2026-09-30','test.xlsx',$2,$3,$4,$5) id`,
    [company, (++counter).toString(16).padStart(64,'0'), JSON.stringify(entries), user, [station]])).rows[0].id;
  const revoke = (batch, scope = [station], reason = 'Incorrect uploaded inputs') => db.query('select workforce_revoke_payout_import($1,$2,$3,$4,$5) result', [company,batch,user,reason,scope]);
  const attendance = { ...rows[0], row_number:2, numeric_value:33 };
  const source = async () => (await db.query('select quantity,source_batch_id,source_row_id from workforce_payout_attendance_values where workforce_id=$1',[attendance.workforce_id])).rows[0];
  const original = await source();
  await db.query('update workforce_manual_attendance_exclusions set new_edits_from=clock_timestamp() where company_id=$1',[company]);
  assert.equal((await db.query('select workforce_manual_attendance_row_allowed($1,$2,$3) ok',[company,'2026-09-01',original.source_batch_id])).rows[0].ok,false);
  const replay=async batchId=>(await db.query(`select workforce_payout_import_replay_state(company_id,effective_from,effective_to,file_sha256) state from workforce_payout_import_batches where id=$1`,[batchId])).rows[0].state;
  assert.equal((await replay(original.source_batch_id)).excludedAttendanceOnly,true,'Old excluded attendance may be uploaded anew');
  const a = await save([attendance]);
  assert.equal((await replay(a)).excludedAttendanceOnly,false,'New upload retries remain duplicates');
  assert.equal((await db.query('select undo_version from workforce_payout_import_batches where id=$1',[a])).rows[0].undo_version,1);
  assert.equal(Number((await source()).quantity),33);
  assert.equal((await db.query('select count(*)::int n from workforce_reviewed_attendance_values where workforce_id=$1',[attendance.workforce_id])).rows[0].n,1,'New uploads count after exclusion cutoff');
  assert.equal((await db.query("select current_setting('app.payout_import_capture',true) ctx")).rows[0].ctx,'','Capture context cannot bleed into later actions');
  const changes = (await db.query('select * from workforce_payout_import_changes where batch_id=$1',[a])).rows;
  assert.equal(changes.length,1); assert.equal(Number(changes[0].before_value.quantity),Number(original.quantity));
  await assert.rejects(revoke(a, []),/every affected location/);
  await assert.rejects(revoke(a,[station],'x'),/reason/);
  await db.exec(`create or replace function workforce_payout_payment_is_processing(uuid,uuid,date,date) returns boolean language sql as 'select true';`);
  await assert.rejects(revoke(a),/Payment Processing/);
  assert.equal(Number((await source()).quantity),33,'Payment lock rejects without changing inputs');
  await db.exec(`create or replace function workforce_payout_payment_is_processing(uuid,uuid,date,date) returns boolean language sql as 'select false';`);
  await revoke(a);
  assert.deepEqual(await source(),original,'Undo restores original quantity and source provenance');
  assert.equal((await db.query('select count(*)::int n from workforce_reviewed_attendance_values where workforce_id=$1',[attendance.workforce_id])).rows[0].n,0,'Undo must not re-enable old excluded attendance');
  assert.equal((await revoke(a)).rows[0].result.alreadyRevoked,true,'Retry is idempotent');
  assert.ok((await db.query('select count(*)::int n from test_upload_refresh_events')).rows[0].n>0,'Revoke schedules payout refresh');
  assert.equal((await db.query('select count(*)::int n from workforce_payout_import_rows where batch_id=$1',[a])).rows[0].n,1,'Original import retained');

  const b = await save([{...attendance,numeric_value:34}]);
  const c = await save([{...attendance,numeric_value:35}]);
  await assert.rejects(revoke(b),/later changes/);
  assert.equal(Number((await source()).quantity),35);
  await revoke(c); await revoke(b);
  assert.deepEqual(await source(),original,'Later upload can be reversed before an earlier upload');

  const d = await save([{...attendance,numeric_value:36}]);
  const clear = await save([{...attendance,action:'CLEAR',numeric_value:null}]);
  assert.equal(await source(),undefined);
  await revoke(clear); assert.equal(Number((await source()).quantity),36,'CLEAR reversal restores its prior input');
  await revoke(d);

  const production = {...rows[2],row_number:3,numeric_value:17};
  const mixed = await save([attendance, production]);
  assert.equal((await replay(mixed)).excludedAttendanceOnly,false,'Mixed input files cannot bypass duplicate checks');
  const later = await save([{...attendance,numeric_value:37}]);
  const beforeMixed = (await db.query('select * from workforce_custom_production_inputs where source_batch_id=$1',[mixed])).rows;
  await assert.rejects(revoke(mixed),/later changes/);
  assert.deepEqual((await db.query('select * from workforce_custom_production_inputs where source_batch_id=$1',[mixed])).rows,beforeMixed,'Failure rolls back every row in mixed upload');
  await revoke(later); await revoke(mixed);

  const legacy = await save([{...attendance,numeric_value:38}]);
  await db.query('delete from workforce_payout_import_changes where batch_id=$1',[legacy]);
  await db.query('update workforce_payout_import_batches set undo_version=null where id=$1',[legacy]);
  await revoke(legacy); assert.equal(await source(),undefined,'Historical revoke removes surviving input without inventing a prior value');
  const legacyClear = await save([{...attendance,action:'CLEAR',numeric_value:null}]);
  await db.query('update workforce_payout_import_batches set undo_version=null where id=$1',[legacyClear]);
  await assert.rejects(revoke(legacyClear),/older upload includes Clear/);

  const history = async (scope, batch=null) => (await db.query("select workforce_payout_upload_history($1,'2026-09-01','2026-09-30',$2,0,$3) data",[company,scope,batch])).rows[0].data.rows;
  assert.deepEqual(await history([]),[]); assert.deepEqual(await history([],a),[]);
  const list=await history([station]); assert.ok(list.some(x=>x.id===a && x.revoked_at && x.uploaded_by==='Upload Operator'));
  const detail=await history([station],a);assert.equal(detail[0].dropx_id,rows[0].dropx_id);assert.equal(detail[0].numeric_value,33);
  const scopedCompany=(await db.query("select workforce_payout_upload_history('00000000-0000-0000-0000-000000000099','2026-09-01','2026-09-30',null,0,$1) data",[a])).rows[0].data.rows;
  assert.deepEqual(scopedCompany,[],'Tenant isolation');
  const filtered=(await db.query("select workforce_payout_upload_history($1,'2026-09-01','2026-09-30',$2,0,null,$3,'revoked') data",[company,[station],'Upload Operator'])).rows[0].data;
  assert.ok(filtered.rows.length>0 && filtered.rows.every(row=>row.revoked_at),'Status and search apply before pagination');
  assert.ok(filtered.states.includes('recorded') && filtered.states.includes('revoked'),'Status choices ignore their own selected filter');
  const empty=(await db.query("select workforce_payout_upload_history($1,'2026-09-01','2026-09-30',$2,0,null,'does-not-exist','all') data",[company,[station]])).rows[0].data;
  assert.deepEqual(empty,{rows:[],states:[]});
  const hidden='00000000-0000-4000-8000-000000001999';
  await db.query('insert into stations(id,company_id,station_code) values($1,$2,$3)',[hidden,company,'HIDDEN']);
  await db.query(`insert into workforce_payout_import_rows(batch_id,company_id,row_number,action,workforce_id,dropx_id_snapshot,station_id,input_type,field_code_snapshot,effective_from,effective_to,numeric_value)
    select batch_id,company_id,99,action,workforce_id,dropx_id_snapshot,$2,input_type,field_code_snapshot,effective_from,effective_to,numeric_value from workforce_payout_import_rows where batch_id=$1 limit 1`,[b,hidden]);
  assert.equal((await history([station])).find(row=>row.id===b).can_revoke_scope,false);
  assert.equal((await history([station])).find(row=>row.id===b).visible_rows,1,'Hidden station rows never inflate scoped totals');
  await assert.rejects(revoke(b),/every affected location/,'Whole-batch revoke cannot touch a hidden station');
  for(const role of ['anon','authenticated']) {
    assert.equal((await db.query("select has_function_privilege($1,'workforce_revoke_payout_import(uuid,uuid,uuid,text,uuid[])','execute') ok",[role])).rows[0].ok,false);
    assert.equal((await db.query("select has_table_privilege($1,'workforce_payout_import_changes','select') ok",[role])).rows[0].ok,false);
  }
  console.log('Upload history/revoke: real importer, migration twice, new vs excluded attendance, restore/provenance, CLEAR, retry, locks, scope, tenant isolation, atomic rollback, superseding uploads, refresh and legacy history passed.');
}
