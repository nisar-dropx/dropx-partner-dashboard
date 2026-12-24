import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

const migration=file=>readFileSync(new URL('../../supabase/migrations/'+file,import.meta.url),'utf8');
test('customise, reset, stop and re-enable preserve payout history, even across station edits',async()=>{
 const db=new PGlite();
 try{
 await db.exec(`
 create role anon; create role authenticated; create role service_role;
 create table stations(id uuid,company_id uuid,station_code text);
 create table workforce(id uuid,company_id uuid,designation_id uuid,deleted_at timestamptz);
 create table payment_methods(id uuid,company_id uuid,code text);
 create table biometric_enrolments(company_id uuid,account_id uuid,location_id uuid,status text,effective_from date,effective_to date);
 create table field_executive_provider_mappings(id uuid,company_id uuid,workforce_id uuid,payment_method_id uuid,provider_member_id text,provider_id uuid,station_id uuid,status text,effective_from date,effective_to date,payment_values jsonb);
 `);
 await db.exec(migration('20261224112000_da_attendance_bonus.sql'));
 await db.exec(`
 create temporary table fixture as select gen_random_uuid() company,gen_random_uuid() station,gen_random_uuid() worker,gen_random_uuid() designation,
 gen_random_uuid() method, gen_random_uuid() mapping,gen_random_uuid() provider,gen_random_uuid() plan,
 (date_trunc('month',now() at time zone 'Asia/Kolkata') + interval '1 month')::date cycle;
 insert into stations select station,company,'KLZA' from fixture;
 insert into workforce select worker,company,designation,null from fixture;
 insert into payment_methods select method,company,'PER_PACKET' from fixture;
 insert into field_executive_provider_mappings select mapping,company,worker,method,'X',provider,station,'active',cycle-interval '1 year',null,'{"DELIVERY":17}' from fixture;
 insert into da_bonus_plans(id,company_id,station_id,designation_id,starts_on,rules,updated_by) select plan,company,station,designation,cycle-interval '3 months','{"bonus":100}','original' from fixture;
 insert into da_bonus_assignments(company_id,plan_id,station_id,workforce_id,mapping_id,payment_method_id,provider_member_id,provider_id,starts_on,updated_by)
 select company,plan,station,worker,mapping,method,'X',provider,cycle-interval '2 months','original' from fixture;`);
 const read=async()=> (await db.query(`select rules->>'bonus' rate,ends_on=cycle-1 historic,payment_values->>'DELIVERY' base from da_bonus_active,fixture order by starts_on`)).rows;
 const before=await read();
 await db.exec(migration('20261224120916_da_bonus_versions.sql'));
 assert.deepEqual(await read(),before);
 const save=async(fields)=>db.exec(`update da_bonus_assignments set starts_on=(select cycle from fixture),${fields}`);
 await save(`custom_rules='{"bonus":150}'`);
 const old={rate:'100',historic:true,base:'17'};
 assert.deepEqual(await read(),[old,{rate:'150',historic:null,base:'17'}]);
 await db.exec(`update da_bonus_plans set starts_on=(select cycle from fixture),rules='{"bonus":200}'`);
 assert.deepEqual(await read(),[old,{rate:'150',historic:null,base:'17'}]);
 await save('custom_rules=null');
 assert.deepEqual(await read(),[old,{rate:'200',historic:null,base:'17'}]);
 await save('enabled=false');
 assert.deepEqual(await read(),[old]);
 await save('enabled=true');
 await db.exec('update da_bonus_plans set enabled=false');
 assert.deepEqual(await read(),[old]);
 await db.exec('update da_bonus_plans set enabled=true');
 assert.equal((await read()).length,2);
 await assert.rejects(db.exec("update da_bonus_assignments set starts_on=starts_on-interval '1 month'"),/Refresh/);
 await assert.rejects(save('workforce_id=gen_random_uuid()'),/identity/);
 await db.exec('set role authenticated');
 await assert.rejects(db.query('select * from da_bonus_history'),/permission denied/);
 }finally{await db.close()}
});
