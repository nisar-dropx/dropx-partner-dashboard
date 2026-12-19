import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

test('station notifications are driven by new transitions and exclude blocked rows before limiting', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table stations (id uuid default gen_random_uuid(), company_id uuid default gen_random_uuid(), station_email text);
    create table payment_requests (id uuid default gen_random_uuid(), company_id uuid, location_id uuid, source_system text,
      status text, approval_status text, bank_status text, current_approver_user_id uuid, utr_cin text,
      processed_email_sent_at timestamptz, details_required_email_sent_at timestamptz);
    create table payment_email_attempts (company_id uuid, request_id uuid, event_type text, status text, created_at timestamptz default now());
    insert into stations(station_email) values ('pmb@example.test'),('chm@example.test'),(null);
    insert into payment_requests(company_id, location_id, status, bank_status, utr_cin)
      select company_id,id,'processed','Paid','old' from stations;
  `);
  await db.exec(readFileSync(new URL('../../supabase/migrations/20261219083000_station_payment_mail.sql',import.meta.url),'utf8'));
  const due = async () => (await db.query('select * from due_station_payment_mail()')).rows;
  assert.deepEqual(await due(),[]);
  await db.exec(`
    update payment_requests set status='processed', bank_status='Paid';
    insert into payment_requests(company_id,location_id,status,bank_status,utr_cin)
      select company_id,id,'processed','Paid','blocked' from stations cross join generate_series(1,120);
    insert into payment_email_attempts(company_id,request_id,event_type,status)
      select company_id,id,'payment_processed','uncertain' from payment_requests where utr_cin='blocked' and
      location_id in (select id from stations where station_email is not null);
    insert into payment_requests(company_id,location_id,status,approval_status,source_system)
      select company_id,id,'pending','PENDING',source from stations cross join
      (values ('OPS_ADHOC_DA'),(null),('PEOPLE_HRMS_PAY_ADVANCE')) v(source);
    update payment_requests set status='approved',approval_status='FINAL_APPROVED' where status='pending';
  `);
  const approvals = await due();
  assert.equal(approvals.length,4);
  assert.notEqual(approvals[0].company_id,approvals[1].company_id);
  assert.ok(approvals.every(r=>r.kind==='details'));
  await db.exec(`
    update payment_requests set details_required_email_sent_at=now() where status='approved';
    update payment_requests set status='processing',approval_status='PROCESSING' where status='approved';
    update payment_requests set status='processed',bank_status='Paid',utr_cin=' ' where status='processing';
  `);
  assert.deepEqual(await due(),[]);
  await db.exec("update payment_requests set utr_cin='new' where utr_cin=' '");
  const paid=await due();
  assert.equal(paid.length,4);
  assert.ok(paid.every(r=>r.kind==='processed'));
  for (const [i,status] of ['sending','accepted','failed','uncertain'].entries()) {
    await db.query("insert into payment_email_attempts values($1,$2,'payment_processed',$3,clock_timestamp())",[paid[i].company_id,paid[i].id,status]);
  }
  assert.deepEqual(await due(),[]);
  await db.exec("update payment_email_attempts set created_at=now()-interval '6 minutes' where status='failed'");
  assert.deepEqual(await due(),[paid[2]]);
  await db.exec("update payment_requests set processed_email_sent_at=now() where utr_cin='new'");
  assert.deepEqual(await due(),[]);
});
