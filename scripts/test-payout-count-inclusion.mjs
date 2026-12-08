import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
const company='00000000-0000-4000-8000-000000000001',worker='00000000-0000-4000-8000-000000000002',station='00000000-0000-4000-8000-000000000003',actor='00000000-0000-4000-8000-000000000004';
await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
create table companies(id uuid primary key);create table workforce(id uuid primary key,company_id uuid);create table stations(id uuid primary key,company_id uuid);
create table test_flags(processing boolean);insert into test_flags values(false);
create function lock_workforce_payment_allocation_company(uuid) returns void language sql as 'select';
create function workforce_assert_payout_not_processing(uuid,uuid,date,date) returns void language plpgsql security definer set search_path='' as $$begin if (select processing from public.test_flags) then raise exception 'Payment Processing';end if;end$$;
create function workforce_advance_recovery_snapshot_hash(uuid,date,date) returns text language sql as $$select 'base'::text$$;
create function enqueue_workforce_payout_dependency_refresh(uuid,uuid,uuid,date,date,uuid) returns void language sql as 'select';
insert into companies values('${company}');insert into workforce values('${worker}','${company}');insert into stations values('${station}','${company}');`);
const sql=readFileSync(new URL('../supabase/migrations/20261207092434_payout_excluded_count_inclusions.sql',import.meta.url),'utf8');
await db.exec(sql);await db.exec(sql);
const hash=async()=>(await db.query(`select workforce_advance_recovery_snapshot_hash($1,'2026-11-01','2026-11-30') hash`,[company])).rows[0].hash;
await db.exec(`grant select on workforce,stations to service_role;
revoke all on function workforce_assert_payout_not_processing(uuid,uuid,date,date) from public,anon,authenticated,service_role;`);
const save=async(count,expected,allowed=[station])=>{
 await db.exec('set role service_role');
 try {return await db.query(`select workforce_save_count_inclusion($1,$2,$3,'2026-11-07','DELIVERY',17,'source',$4,75,$5,'Partial count restored',$6,$7::uuid[])`,[company,worker,station,count,actor,expected,allowed]);}
 finally {await db.exec('reset role');}
};
await assert.rejects(save(25,await hash()),/permission denied for function workforce_assert_payout_not_processing/);
const permissionFix=readFileSync(new URL('../supabase/migrations/20261208061032_count_inclusion_processing_guard_permission.sql',import.meta.url),'utf8');
await db.exec(permissionFix);await db.exec(permissionFix);
const initial=await hash();assert.equal(initial,'base');await save(25,initial);assert.notEqual(await hash(),initial);
await assert.rejects(save(30,initial),/Payout changed/);
await assert.rejects(save(76,await hash()),/valid count/);
await assert.rejects(save(-1,await hash()),/valid count/);
await assert.rejects(save(30,await hash(),[]),/Location access denied/);
await db.exec('update test_flags set processing=true');await assert.rejects(save(30,await hash()),/Payment Processing/);
await db.exec('update test_flags set processing=false');await save(40,await hash());
assert.equal((await db.query('select count(*)::int total from workforce_payout_count_inclusions')).rows[0].total,1);
assert.equal((await db.query('select count(*)::int total from workforce_payout_count_inclusion_events')).rows[0].total,2);
for(const role of ['anon','authenticated']) {
 const grants=(await db.query(`select has_table_privilege($1,'workforce_payout_count_inclusions','select') readable,has_function_privilege($1,'workforce_save_count_inclusion(uuid,uuid,uuid,date,text,numeric,text,numeric,numeric,uuid,text,text,uuid[])','execute') callable`,[role])).rows[0];
 assert.equal(grants.readable,false);assert.equal(grants.callable,false);
 assert.equal((await db.query(`select has_function_privilege($1,'workforce_assert_payout_not_processing(uuid,uuid,date,date)','execute') callable`,[role])).rows[0].callable,false);
}
await db.close();console.log('Count inclusion migration: service-role permission regression, repeat-safe grant, audit, stale write, bounds, scope, processing lock and private client permissions passed.');
