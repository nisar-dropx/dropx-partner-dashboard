import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
export async function testWorkedIdMappingLock(db, { id, company, worker }) {
  await db.exec(`alter table workforce_payout_publications add column if not exists notification_status text;
    create table test_mapping_open(workforce_id uuid,period_start date,period_end date);
    create or replace function workforce_payout_mapping_revision_state(uuid,uuid)
      returns table(period_start date,period_end date,revision_pending boolean) language sql as
      'select period_start,period_end,true from public.test_mapping_open where workforce_id=$2';`);
  const sql = readFileSync('supabase/migrations/20261203074304_worked_id_mapping_lock_visibility.sql', 'utf8');
  await db.exec(sql); await db.exec(sql);
  const person = id(9871);
  const check = date => db.query('select worked_id_check_open($1,$2,$3)', [company, person, date]);
  await check('2026-11-10');
  await db.query(`insert into workforce_payout_publications(id,company_id,workforce_id,station_id,period_start,period_end,publication_kind)
    values($1,$2,$3,$4,'2026-11-01','2026-11-30','worksheet')`, [id(9872), company, person, id(9873)]);
  await assert.rejects(check('2026-11-10'), /Mapping locked/);
  await check('2026-12-10');
  await db.query(`insert into test_mapping_open values($1,'2026-11-01','2026-11-30')`, [person]);
  await check('2026-11-10');
  await db.query(`update workforce_payout_publications set notification_status='sending' where id=$1`, [id(9872)]);
  await assert.rejects(check('2026-11-10'), /Mapping locked/);
  await db.query(`update workforce_payout_publications set notification_status=null where id=$1`, [id(9872)]);
  await db.query(`insert into workforce_payout_payment_items(id,company_id,workforce_id,period_start,period_end,status)
    values($1,$2,$3,'2026-11-20','2026-11-30','processing')`, [id(9874),company,person]);
  await assert.rejects(check('2026-11-10'), /bank-processing/);
  const access = await db.query("select has_function_privilege('authenticated','worked_id_mapping_locks(uuid,uuid[],date,date)','execute') allowed");
  assert.equal(access.rows[0].allowed, false);
  console.log('Worked ID selected-month mapping locks, explicit unlock, notification race, paid guards and service-only access passed.');
}
