import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

export async function testVehicleOnlyReviewLocks(db,{company,worker,id}) {
 const original=readFileSync(new URL('../supabase/migrations/20261108173134_daily_id_usage_review.sql',import.meta.url),'utf8');
 const definition=name=>{
  const start=original.indexOf(`create or replace function public.${name}(`);
  assert.ok(start>=0);
  return original.slice(start,original.indexOf('$$;',start)+3);
 };
 await db.exec(`
 alter table payment_requests add column request_no text,add column adhoc_workforce_id uuid,add column adhoc_work_date date,add column adhoc_provider_employee_id text;
 create table workforce_worked_id_reviews(id uuid,company_id uuid,workforce_id uuid,decision text,work_date date);
 create table workforce_worked_id_shares(review_id uuid,source_shipment_id uuid,owner_workforce_id uuid);
 `);
 await db.exec(definition('daily_id_usage_locks'));
 await db.exec(definition('guard_worked_id_adhoc_payment'));
 // A cloned table isolates this guard from bank settlement and identity guards,
 // which the enclosing integration test has already exercised.
 await db.exec(`create table review_payment_probe (like payment_requests);
 create trigger review_probe_guard before insert or update on review_payment_probe
 for each row execute function guard_worked_id_adhoc_payment();`);
 await db.query('insert into workforce_worked_id_reviews values($1,$2,$3,$4,$5)',[id(80),company,worker,'worked','2026-11-06']);
 await db.query('insert into workforce_worked_id_shares values($1,$2,$3)',[id(80),id(30),worker]);
 const probe=(n,confirmed,effect,status='processed')=>db.query(`insert into review_payment_probe(id,company_id,delivery_performer_workforce_id,delivery_work_date,status,delivery_identity_confirmed,adhoc_payout_effect,delivery_payout_station_ids) values($1,$2,$3,'2026-11-06',$4,$5,$6,'{}')`,[n,company,worker,status,confirmed,effect]);
 await assert.rejects(()=>probe(80,true,'none'),/already allocated/,'Reproduces incorrect vehicle-only lock');
 const snapshot=(await db.query('select to_jsonb(p) data from payment_requests p order by id')).rows;
 const migration=readFileSync(new URL('../supabase/migrations/20261203155632_vehicle_only_expenses_preserve_da_review.sql',import.meta.url),'utf8');
 await db.exec(migration);await db.exec(migration);
 assert.deepEqual((await db.query('select to_jsonb(p) data from payment_requests p order by id')).rows,snapshot,'No historical choice, amount or payment is changed');
 const locks=async()=> (await db.query('select workforce_id,from_date::text,to_date::text,reason from daily_id_usage_locks($1,$2,$3)',[company,'2026-11-01','2026-11-30'])).rows;
 let rows=await locks();
 // Existing fixture has both a driver and separate DA on Nov 6, and ODCD Nov 7.
 assert.ok(rows.some(r=>r.reason?.startsWith('Bank payment')),'Bank locks preserved');
 assert.ok(rows.some(r=>r.reason==='Finalized payroll payment'),'Finalized payroll protected');
 // request_no was null in fixtures, so reason is null for their ad hoc rows.
 assert.ok(rows.some(r=>r.from_date==='2026-11-06' && r.reason===null),'Driver lock preserved');
 assert.ok(rows.some(r=>r.from_date==='2026-11-07' && r.reason===null),'Base-only lock preserved');
 // Query the narrowed rule with only one request visible, preserving real rows.
 await db.exec('begin');
 await db.exec('alter table payment_requests disable trigger user');
 await db.exec("update payment_requests set status='approved' where id<>4;delete from workforce_payout_effective_paid_allocations;delete from workforce_payout_payment_items");
 assert.equal((await locks()).length,0,'Separate DA vehicle expense leaves attendance review unlocked');
 await db.exec("update payment_requests set delivery_identity_confirmed=false where id=4");
 assert.equal((await locks()).length,1,'Legacy none-effect payment stays protected');
 await db.exec("update payment_requests set delivery_identity_confirmed=true,adhoc_payout_effect=null where id=4");
 assert.equal((await locks()).length,1,'Unknown effect fails closed');
 await db.exec('rollback');
 await probe(81,true,'none');
 await probe(82,true,'none','approved');
 await db.exec("update review_payment_probe set status='processing' where id=82;update review_payment_probe set status='processed' where id=82;update review_payment_probe set status='processed' where id=82");
 for(const effect of ['full_day','base_only',null]) await assert.rejects(()=>probe(83,true,effect),/already allocated/);
 await assert.rejects(()=>probe(84,false,'none'),/already allocated/,'Legacy paid DA work still conflicts');
 for(const role of ['anon','authenticated']) {
  await db.exec(`set role ${role}`);
  await assert.rejects(()=>locks(),/permission denied/);
  await db.exec('reset role');
 }
 assert.deepEqual((await db.query('select to_jsonb(p) data from payment_requests p order by id')).rows,snapshot);
 console.log('PASS vehicle-only expenses do not block reviewed work; driver, ODCD, legacy and bank locks remain; saved payments unchanged.');
}
