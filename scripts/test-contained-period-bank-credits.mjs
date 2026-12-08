import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
process.on('uncaughtException', error => {
 console.error(error.message, error.where ?? '', error.query?.slice(0,160) ?? '', error.stack?.slice(-900) ?? '');
 process.exit(1);
});

// Execute real pre-migration candidates, creator and settled-allocation view.
// External auth/locking/formatting dependencies are isolated stubs; all money,
// period, station reconciliation and operation replay logic is production SQL.
const db = new PGlite();
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const company=id(1), worker=id(2), station=id(3), actor=id(4), bank=id(5);
await db.exec(`
 create schema auth; create table auth.users(id uuid);
 create table public.companies(id uuid);
 create table public.workforce_payout_payment_events(id uuid default gen_random_uuid(),company_id uuid,batch_id uuid,payment_item_id uuid,event_type text,event_data jsonb,actor_user_id uuid);
 create function public.workforce_payout_mapping_revision_state(uuid,uuid) returns table(period_start date,period_end date,revision_pending boolean) language sql as $$select null::date,null::date,false where false$$;
 create function public.workforce_payout_source_payment_is_on_hold(uuid,uuid,uuid,date,date) returns boolean language sql as $$select false$$;
 create function public.workforce_payout_dispute_blocks_bank_row(uuid,uuid,uuid,date,date) returns boolean language sql as $$select false$$;
 create function public.lock_workforce_payment_allocation_company(uuid) returns void language sql as $$select$$;
 create function public.workforce_payout_bank_account_canonical(text) returns text language sql as $$select $1$$;
 create function public.workforce_payout_bank_ifsc_canonical(text) returns text language sql as $$select $1$$;
 create function public.payout_bank_reference_dropx_canonical(text) returns text language sql as $$select $1$$;
 create function public.workforce_payout_payment_reference(text,date,integer) returns text language sql as $$select 'WF'||$1||to_char($2,'MMYYYY')||'V'||$3$$;
 create function public.workforce_payout_payment_batch_result(uuid,boolean) returns jsonb language sql as $$select jsonb_build_object('id',$1,'replayed',$2)$$;
`);
await db.exec(readFileSync(new URL('./fixtures/contained-period-bank-baseline.sql',import.meta.url),'utf8'));
const sql=readFileSync(new URL('../supabase/migrations/20261208052842_contained_period_payment_credits.sql',import.meta.url),'utf8');
await db.exec(sql); await db.exec(sql);
const locationProcessingSql=readFileSync(new URL('../supabase/migrations/20261208122100_payout_processing_location_scope.sql',import.meta.url),'utf8');
await db.exec(locationProcessingSql);await db.exec(locationProcessingSql);
await db.query('insert into companies values($1)',[company]);
await db.query('insert into auth.users values($1)',[actor]);
await db.query(`insert into workforce(id,company_id,dropx_id,full_name,is_active,lifecycle_status,onboarding_status,bank_account_no,ifsc_code) values($1,$2,'TEST1','Synthetic Worker',true,'active','active','1234567890','FDRL0001111')`,[worker,company]);
await db.query(`insert into stations(id,company_id,station_code) values($1,$2,'TEST')`,[station,company]);
await db.query('update workforce set location_id=$1 where id=$2',[station,worker]);
await db.query(`insert into workforce_payout_linked_pan_aadhaar(company_id,account_id) values($1,$2)`,[company,worker]);
await db.query(`insert into payment_banks(id,company_id,bank_code,account_no,ifsc,is_active) values($1,$2,'FEDERAL_BANK','1234567890','FDRL0001111',true)`,[bank,company]);
async function publish(n,from,to,amount,w=worker,s=station){
 await db.query(`insert into workforce_payout_review_submissions(id,company_id,subject_type,subject_id,location_id,period_start,period_end,status) values($1,$2,'workforce',$3,$4,$5,$6,'under_review')`,[id(n+1000),company,w,s,from,to]);
 await db.query(`insert into workforce_payout_publications(id,company_id,workforce_id,station_id,revision,publication_kind,period_start,period_end,published_at,snapshot_hash,snapshot,review_submission_id) values($1,$2,$3,$4,1,'worksheet',$5,$6,now(),'testhash',jsonb_build_object('schema_version','2','source','workforce_payout_worksheet','worksheet',jsonb_build_object('payment_eligible',true),'item',jsonb_build_object('workforce_id',($3::uuid)::text,'net_amount',$7::numeric,'station_code','TEST')),$8)`,[id(n),company,w,s,from,to,amount,id(n+1000)]);
}
async function pay(n,from,to,amount,settled=amount,status='paid',w=worker,s=station,pub=id(10),tenant=company){
 await db.query(`insert into workforce_payout_payment_items(id,company_id,workforce_id,batch_id,period_start,period_end,status,instruction_amount,settled_amount,payment_version,created_at,finalized_at) values($1,$2,$3,$1,$4,$5,$6,$7,$8,1,now(),now())`,[id(n),tenant,w,from,to,status,amount,settled]);
 await db.query(`insert into workforce_payout_payment_allocations(id,company_id,payment_item_id,publication_id,station_id,instruction_amount_snapshot) values($1,$2,$3,$4,$5,$6)`,[id(n+1000),tenant,id(n),pub,s,amount]);
}
const selection=JSON.stringify([{workforce_id:worker,station_id:station}]);
const preview=async(from='2026-11-01',to='2026-11-30')=>(await db.query('select * from workforce_preview_payout_payment_rows($1,$2,$3,$4::jsonb)',[company,from,to,selection])).rows[0];
const candidate=async()=>(await db.query('select * from workforce_payout_payment_row_candidates($1,$2,$3,$4::jsonb)',[company,'2026-11-01','2026-11-30',selection])).rows[0];
const overlap=async(from='2026-11-01',to='2026-11-30')=>(await db.query("select payout_bank_period_overlap($1,'workforce',$2,$3,$4,$5) blocked",[company,worker,station,from,to])).rows[0].blocked;
const batch=async(op=id(70))=>(await db.query(`select workforce_create_payout_payment_row_batch($1,$2,$3,$4,$5,'2026-11-01','2026-11-30','2026-12-08',$6::jsonb) result`,[company,actor,op,'a'.repeat(64),bank,selection])).rows[0].result;
await publish(10,'2026-11-01','2026-11-27',27000);
await pay(20,'2026-11-01','2026-11-27',27000);
assert.equal(Number((await preview()).paid_amount),27000,'Paid money remains visible before full-month publication');
await publish(11,'2026-11-01','2026-11-30',30000);
let p=await preview(); assert.equal(Number(p.paid_amount),27000); assert.equal(Number(p.available_to_pay),3000); assert.equal(p.payment_status,'Partially Paid'); assert.equal(p.eligible,true); assert.equal(await overlap(),false);
// Both supported bank creation APIs must issue the same remaining amount.
await db.exec('begin');
const legacy=(await db.query(`select * from workforce_payout_payment_candidates($1,'2026-11-01','2026-11-30',$2::uuid[])`,[company,[worker]])).rows[0];
assert.equal(Number(legacy.paid_amount),27000);assert.equal(Number(legacy.available_to_pay),3000);assert.equal(legacy.eligible,true);
const legacyBatch=(await db.query(`select workforce_create_payout_payment_batch($1,$2,$3,$4,$5,'2026-11-01','2026-11-30','2026-12-08',$6::uuid[]) result`,[company,actor,id(80),'b'.repeat(64),bank,[worker]])).rows[0].result;
assert.equal(Number((await db.query('select instruction_amount from workforce_payout_payment_items where batch_id=$1',[legacyBatch.id])).rows[0].instruction_amount),3000);
await db.exec('rollback');
// Wrong month, worker, company and cancelled/reversed/failed items never credit.
await pay(21,'2026-10-01','2026-10-31',10000);
await pay(22,'2026-11-01','2026-11-27',10000,10000,'cancelled');
await pay(23,'2026-11-01','2026-11-27',10000,10000,'failed');
await pay(24,'2026-11-01','2026-11-27',10000,10000,'paid',id(99));
await pay(25,'2026-11-01','2026-11-27',10000,10000,'paid',worker,station,id(10),id(99));
assert.equal(Number((await preview()).paid_amount),27000);
const ledgerBefore=(await db.query('select id,status,instruction_amount,settled_amount from workforce_payout_payment_items order by id')).rows;
const first=await batch(); assert.equal(first.replayed,false);
const created=(await db.query("select * from workforce_payout_payment_items where batch_id=$1",[first.id])).rows[0];
assert.equal(Number(created.instruction_amount),3000);assert.equal(Number(created.paid_before_amount),27000);assert.equal(Number(created.current_target_amount),30000);
assert.equal((await batch()).replayed,true,'Operation retry cannot create another top-up');
assert.equal((await db.query('select count(*)::int n from workforce_payout_payment_items where batch_id=$1',[first.id])).rows[0].n,1);
await assert.rejects(batch(id(71)),/processing/i);
await db.exec('begin');
const secondStation=id(150);
await db.query(`insert into stations(id,company_id,station_code) values($1,$2,'SECOND')`,[secondStation,company]);
await publish(151,'2026-11-01','2026-11-30',9000,worker,secondStation);
const secondSelection=JSON.stringify([{workforce_id:worker,station_id:secondStation}]);
const secondPreview=(await db.query(`select * from workforce_payout_payment_row_candidates($1,'2026-11-01','2026-11-30',$2)`,[company,secondSelection])).rows[0];
assert.equal(secondPreview.eligible,true,'One location processing does not block the other location');
assert.notEqual(secondPreview.payment_status,'Payment Processing');
assert.equal(Number(secondPreview.processing_amount),0);
const secondBatch=(await db.query(`select workforce_create_payout_payment_row_batch($1,$2,$3,$4,$5,'2026-11-01','2026-11-30','2026-12-08',$6) result`,[company,actor,id(152),'f'.repeat(64),bank,secondSelection])).rows[0].result;
assert.equal(Number((await db.query('select instruction_amount from workforce_payout_payment_items where batch_id=$1',[secondBatch.id])).rows[0].instruction_amount),9000);
assert.equal((await db.query(`select workforce_payout_location_is_processing($1,$2,$3,'2026-11-01','2026-11-30') processing`,[company,worker,secondStation])).rows[0].processing,true);
await db.exec('rollback');
assert.deepEqual((await db.query('select id,status,instruction_amount,settled_amount from workforce_payout_payment_items where batch_id<>$1 order by id',[first.id])).rows,ledgerBefore);
// Finalized top-up is an incremental settlement, never its full target.
await db.query("update workforce_payout_payment_items set status='paid',settled_amount=instruction_amount where id=$1",[created.id]);
p=await preview();assert.equal(Number(p.paid_amount),30000);assert.equal(Number(p.available_to_pay),0);assert.equal(p.payment_status,'Paid');
assert.equal(await overlap('2026-11-01','2026-11-27'),true,'A smaller period cannot reuse a later full-period settlement');
// A partial settlement deducts the settled amount, not the file face value.
await db.query('update workforce_payout_payment_items set settled_amount=2000 where id=$1',[created.id]);
assert.equal(Number((await preview()).available_to_pay),1000);
// Reversal removes credit through the original effective ledger.
await db.query("update workforce_payout_payment_items set status='cancelled',reversed_at=now() where id=$1",[created.id]);
assert.equal(Number((await preview()).available_to_pay),3000);
// More than one disjoint paid cycle accumulates exactly once.
await publish(12,'2026-11-28','2026-11-29',2000);await pay(26,'2026-11-28','2026-11-29',2000,2000,'paid',worker,station,id(12));
assert.equal(Number((await preview()).paid_amount),29000);assert.equal(Number((await preview()).available_to_pay),1000);
await pay(27,'2026-11-29','2026-11-30',100,100,'processing',worker,station,id(11));
assert.equal(await overlap(),true,'Processing inside the range still blocks');
await db.query("update workforce_payout_payment_items set status='cancelled' where id=$1",[id(27)]);
// Ownership transfers move the credit, and do not double count it.
await db.query('insert into workforce_payout_payment_credit_transfers(company_id,payment_allocation_id,destination_workforce_id,id,created_at,sequence_no) values($1,$2,$3,$4,now(),1)',[company,id(1026),id(99),id(90)]);
assert.equal(Number((await preview()).paid_amount),27000);
// Paise conservation and station isolation are performed by the real view.
await pay(28,'2026-11-01','2026-11-27',0.03,0.02,'paid');
await db.query('update workforce_payout_payment_allocations set instruction_amount_snapshot=0.01 where payment_item_id=$1',[id(28)]);
await db.query('insert into workforce_payout_payment_allocations(id,company_id,payment_item_id,publication_id,station_id,instruction_amount_snapshot) values($1,$2,$3,$4,$5,0.02)',[id(2028),company,id(28),id(10),id(98)]);
const cents=(await db.query('select sum(settled_amount_snapshot)::text n from workforce_payout_period_paid_credits($1,$2,$3,$4) where payment_item_id=$5',[company,worker,'2026-11-01','2026-11-30',id(28)])).rows[0].n;
assert.equal(Number(cents),0.02);
for(const role of ['anon','authenticated']) assert.equal((await db.query("select has_function_privilege($1,'workforce_payout_period_paid_credits(uuid,uuid,date,date)','execute') allowed",[role])).rows[0].allowed,false);
assert.match((await db.query("select pg_get_functiondef('workforce_create_payout_payment_row_batch(uuid,uuid,uuid,text,uuid,date,date,date,jsonb)'::regprocedure) d")).rows[0].d,/lock_workforce_payment_allocation_company/);
await db.close();
console.log('PASS: repeat-safe migration; real settled-credit view; 1–27 → 1–30 balance and creator; replay; processing block; partial settlement; reversal; disjoint cycles; transfers; tenant/station scope; paise; service-only access.');
