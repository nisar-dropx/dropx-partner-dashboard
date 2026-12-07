import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const db=new PGlite();const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
await db.exec(`create role anon;create role authenticated;create role service_role;
create table payment_heads(id uuid,company_id uuid,delivery_identity_policy text);
create table payment_requests(id uuid primary key,company_id uuid,location_id uuid,payment_head_id uuid,status text,amount numeric,bank_paid_amount numeric,bank_utr text,request_no text,source_system text,adhoc_payout_policy text,adhoc_adjustment_id uuid,adhoc_workforce_id uuid,adhoc_work_date date,delivery_identity_confirmed boolean,delivery_performer_mode text,adhoc_payout_effect text,delivery_performer_workforce_id uuid,delivery_work_date date,delivery_payout_station_ids uuid[],updated_at timestamptz,updated_by uuid);
create table workforce_payout_effective_paid_allocations(company_id uuid,credited_workforce_id uuid,period_start date,period_end date);
create table workforce_payroll_runs(id uuid,company_id uuid,status text,period_start date,period_end date);
create table workforce_payroll_items(payroll_run_id uuid,company_id uuid,workforce_id uuid,status text);
create table processing_locks(worker uuid);create table refreshed(worker uuid,station uuid);
create function lock_workforce_payment_allocation_company(uuid) returns void language sql as $$select pg_advisory_xact_lock(1)$$;
create function workforce_assert_payout_not_processing(uuid,uuid,date,date) returns void language plpgsql as $$begin if exists(select 1 from public.processing_locks where worker=$2) then raise exception 'Payment Processing';end if;end$$;
create function workforce_bump_payout_period_dependency_revision(uuid,date) returns void language sql as $$select$$;
create function enqueue_workforce_payout_dependency_refresh(uuid,uuid,uuid,date,date,uuid) returns void language sql as $$insert into public.refreshed values($2,$3)$$;
create function payment_delivery_identity_guard() returns trigger language plpgsql security definer set search_path='' as $$begin
  if tg_op = 'UPDATE' and old.delivery_identity_confirmed then
   if row(old.delivery_performer_mode,old.adhoc_payout_effect) is distinct from row(new.delivery_performer_mode,new.adhoc_payout_effect) then raise exception 'Delivery identity is frozen';end if;
  end if;
  return new;
end$$;
create trigger guard before update on payment_requests for each row execute function payment_delivery_identity_guard();
insert into payment_heads values('${id(2)}','${id(1)}','van_execution');`);

await db.exec(`create function guard_delivery_correction_history() returns trigger language plpgsql as $$begin raise exception 'immutable';end$$;
create table mapping_locks(worker uuid);
create function worked_id_mapping_locks(uuid,uuid[],date,date) returns table(worker uuid) language sql as $$select worker from public.mapping_locks where worker=any($2)$$;`);
const sql=readFileSync(new URL('../supabase/migrations/20261207084255_finance_adhoc_payout_review.sql',import.meta.url),'utf8');await db.exec(sql);await db.exec(sql);
for(const n of [10,11,12])await db.query(`insert into payment_requests(id,company_id,location_id,payment_head_id,status,amount,bank_paid_amount,bank_utr,request_no,delivery_identity_confirmed,delivery_performer_mode,adhoc_payout_effect,delivery_performer_workforce_id,delivery_work_date,delivery_payout_station_ids,updated_at) values($1,$2,$3,$4,'processed',1950,1950,'BANK-UNCHANGED',$5,true,'van_driver','full_day',$6,'2026-11-28',array[$3::uuid],'2026-12-01T00:00:00Z')`,[id(n),id(1),id(3),id(2),'REQUEST'+n,id(n+100)]);
const item=(n,effect='none')=>({id:id(n),updated_at:'2026-12-01T00:00:00Z',effect,reason:'Finance confirmed separate DA delivery'});
const review=(items,apply=false)=>db.query('select review_adhoc_finance_payouts($1,$2,$3,$4) result',[id(1),id(4),JSON.stringify(items),apply]);
await review([item(10)]);assert.equal((await db.query('select count(*)::int n from payment_adhoc_finance_reviews')).rows[0].n,0);
await assert.rejects(()=>db.exec(`update payment_requests set adhoc_finance_payout_effect='none' where id='${id(10)}'`),/audited/);
await assert.rejects(()=>review([item(10,'typo')]),/choose payout treatment/);
await assert.rejects(()=>review([item(10,'base_only')]),/existing ODCD/);
await db.exec(`insert into processing_locks values('${id(111)}')`);await assert.rejects(()=>review([item(10),item(11)],true),/Processing/);await db.exec('delete from processing_locks');
assert.equal((await db.query('select count(*)::int n from payment_adhoc_finance_reviews')).rows[0].n,0);
await db.exec(`insert into mapping_locks values('${id(110)}')`);await assert.rejects(()=>review([item(10)],true),/mapping is locked/);await db.exec('delete from mapping_locks');
await db.exec(`insert into workforce_payout_effective_paid_allocations values('${id(1)}','${id(110)}','2026-11-01','2026-11-30')`);await assert.rejects(()=>review([item(10)],true),/finalized/);await db.exec('delete from workforce_payout_effective_paid_allocations');
await review([item(10)],true);
let row=(await db.query('select * from payment_requests where id=$1',[id(10)])).rows[0];assert.equal(row.adhoc_finance_payout_effect,'none');assert.equal(row.delivery_performer_mode,'van_driver');assert.equal(Number(row.amount),1950);assert.equal(row.bank_utr,'BANK-UNCHANGED');
await assert.rejects(()=>review([item(10)],true),/changed/);
await review([{...item(10,'full_day'),updated_at:row.updated_at}],true);
row=(await db.query('select * from payment_requests where id=$1',[id(10)])).rows[0];assert.equal(row.adhoc_finance_payout_effect,'full_day');assert.equal((await db.query('select count(*)::int n from payment_adhoc_finance_reviews')).rows[0].n,2);
await assert.rejects(()=>db.exec('delete from payment_adhoc_finance_reviews'),/immutable/);
await assert.rejects(()=>db.exec(`insert into payment_requests(id,adhoc_finance_payout_effect) values('${id(90)}','none')`),/Finance review/);
for(const role of ['anon','authenticated']){await db.exec(`set role ${role}`);await assert.rejects(()=>review([item(12)],true),/permission denied/);await assert.rejects(()=>db.exec('select * from payment_adhoc_finance_reviews'),/permission denied/);await db.exec('reset role');}
console.log('PASS Finance migration twice, preview without writes, stale/repeat decisions, audit immutable, original/bank facts frozen, atomic processing/mapping/paid locks and service-only mutations.');await db.close();
