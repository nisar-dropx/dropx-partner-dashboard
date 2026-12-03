import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

const db = new PGlite();
const company='00000000-0000-0000-0000-000000000001';
const station='00000000-0000-0000-0000-000000000002';
const other='00000000-0000-0000-0000-000000000003';
const migration=readFileSync('supabase/migrations/20261203080127_scope_recovery_directory_and_processing_guard.sql','utf8');
try {
 await db.exec(`
 create table hr_engagements(company_id uuid,id text,employee_id text,contractor_id text,person_id text,worker_code text,status text,end_date date);
 create table hr_people(company_id uuid,id text,display_name text,status text);
 create table hr_work_assignments(company_id uuid,id text,engagement_id text,designation_id text,position_title text,location_id uuid,effective_from date,effective_to date,is_primary boolean);
 create table designations(company_id uuid,id text,name text,code text);
 create table station_responsibility_assignments(company_id uuid,station_id uuid,assignment_id text,effective_from date,effective_to date);
 create table nl_loss_sources(company_id uuid,recovery_policy jsonb);
 create table employees(company_id uuid,id text,deleted_at timestamptz);
 create table contractors(company_id uuid,id text,deleted_at timestamptz);
 create table windows(company_id uuid,employee_ref text,salary_month text,payroll_open boolean,payable numeric,processing boolean);
 create table active(company_id uuid,station_id uuid,ref text,employee_code text,full_name text,designation text,is_active boolean);
 create sequence directory_calls;
 create sequence unscoped_calls;
 create function loss_recovery_payroll_windows(p_company uuid,p_refs text[] default null)
 returns table(employee_ref text,salary_month text,payroll_open boolean,payable numeric)
 language plpgsql as $$
 begin
  if p_refs is null then perform nextval('unscoped_calls'); end if;
  return query select w.employee_ref,w.salary_month,w.payroll_open,w.payable from windows w
  where w.company_id=p_company and (p_refs is null or w.employee_ref=any(p_refs));
 end $$;
 create function loss_recovery_people_active_station(p_company uuid,p_station uuid)
 returns table(ref text,employee_code text,full_name text,designation text,is_active boolean)
 language sql stable as $$ select ref,employee_code,full_name,designation,is_active from active where company_id=p_company and station_id=p_station $$;
 insert into nl_loss_sources values('${company}','{"directory_excluded_designations":["HEAD"]}');
 insert into designations values('${company}','head','Head','HEAD');
 insert into hr_engagements
 select '${company}',id,id,null,id,id,'inactive','2026-10-31' from unnest(array['open','paid','zero','remote','responsibility','expired','excluded','deleted']) id;
 insert into hr_people select company_id,person_id,person_id,'inactive' from hr_engagements;
 insert into employees select company_id,employee_id,case when employee_id='deleted' then now() end from hr_engagements;
 insert into hr_work_assignments select company_id,id,id,case when id='excluded' then 'head' end,'Staff',
 case when id in ('remote','responsibility') then '${other}'::uuid else '${station}'::uuid end,
 '2026-01-01',case when id='expired' then '2026-08-31'::date end,true from hr_engagements;
 insert into station_responsibility_assignments values('${company}','${station}','responsibility','2026-01-01',null);
 insert into windows select company_id,'employee:'||id,'2026-10',id<>'paid',case when id='zero' then 0 else 1000 end,false from hr_engagements;
 insert into active values('${company}','${station}','workforce:active','A','Active','DA',true),
 ('${other}','${station}','workforce:foreign','F','Foreign','DA',true);
 `);
 await db.exec(readFileSync('scripts/fixtures/recovery-directory-before-scope.sql','utf8'));
 const directory=()=>db.query('select * from loss_recovery_people_station($1,$2)',[company,station]).then(r=>r.rows);
 const baseline=await directory();
 assert.deepEqual(baseline.map(x=>x.ref),['employee:open','employee:responsibility','workforce:active']);

 // Executable writer fixture isolates the patched allocation/processing path.
 // Source, amount, lifecycle and immutable payroll checks have separate regression suites.
 await db.exec(`
 create table workforce_payout_payment_items(company_id uuid,workforce_id text,status text,period_start date,period_end date);
 create temp table _lrpw_cache(employee_ref text,salary_month text,processing boolean);
 create table payable(eligible boolean);
 insert into payable values(true);
 create function loss_recovery_people(p_company uuid,p_station uuid)
 returns table(ref text,employee_code text,full_name text,designation text,is_active boolean)
 language plpgsql as $$ begin
 perform nextval('directory_calls');
 return query select * from loss_recovery_people_station(p_company,p_station);
 end $$;
 create function nl_loss_assert_period_open(uuid,text,text) returns void language sql as $$ select $$;
 create function lock_workforce_payment_allocation_company(uuid) returns void language sql as $$ select $$;
 create function save_nl_recovery(p_company uuid,p_month text,p_case text,p_version integer,p_outcome text,p_mode text,p_allocations jsonb,p_remarks text,p_actor uuid,p_name text,p_details jsonb default '{}',p_plan jsonb default '{}')
 returns jsonb language plpgsql set search_path=public as $$
 declare
  v_approval text; next_lifecycle text;
  a jsonb; person jsonb; departed jsonb; funded boolean:=false;
  station uuid:='${station}'; pay_month text:=p_plan->>'deduction_month';
  pay payable; people jsonb:='[]';
 begin
 perform public.nl_loss_assert_period_open(p_company,p_month,p_case);
    for a in select value from jsonb_array_elements(p_allocations) loop
      if funded then person:=departed; else
       select to_jsonb(d) into person from loss_recovery_people(p_company,station)d where d.ref=a->>'employee_ref';
      end if;
      if person is null then raise exception 'Selected employee is not linked to this station.'; end if;
      select * into pay from payable;
      if not pay.eligible then raise exception 'Not eligible'; end if;
      people:=people||jsonb_build_array(person);
    end loop;
    return people;
 end $$;
 `);
 await db.exec(migration);
 await db.exec(migration);
 await db.exec("alter sequence unscoped_calls restart with 1");
 assert.deepEqual(await directory(),baseline);
 assert.equal((await db.query('select is_called from unscoped_calls')).rows[0].is_called,false);
 assert.deepEqual((await db.query('select * from loss_recovery_people_station($1,$2)',[company,other])).rows.map(x=>x.ref),['employee:remote','employee:responsibility']);
 assert.deepEqual((await db.query('select * from loss_recovery_people_station($1,$2)',[other,station])).rows.map(x=>x.ref),['workforce:foreign']);
 for (let i=2;i<=5;i++) await db.query("insert into active values($1,$2,$3,$3,$3,'DA',true)",[company,station,'workforce:active'+i]);
 const refs=['workforce:active',...Array.from({length:4},(_,i)=>'workforce:active'+(i+2))];
 const save=(month,selected=refs)=>db.query(
  "select save_nl_recovery($1,'2026-10','test',0,'deduct','equal',$2,'test',null,'test','{}',$3) result",
  [company,JSON.stringify(selected.map(employee_ref=>({employee_ref}))),JSON.stringify({deduction_month:month})]);
 await db.exec('alter sequence directory_calls restart with 1');
 assert.equal((await save('2026-11')).rows[0].result.length,5);
 assert.equal(Number((await db.query('select last_value from directory_calls')).rows[0].last_value),1);
 await assert.rejects(save('2026-11',['workforce:foreign']),/not linked/);
 // Monthly and partial-period bank instructions both block their overlapping month.
 await db.query("insert into workforce_payout_payment_items values($1,'active','processing','2026-11-04','2026-11-10')",[company]);
 await assert.rejects(save('2026-11'),/Payment is processing for 2026-11/);
 assert.equal((await save('2026-12')).rows[0].result.length,5);
 await db.exec("update workforce_payout_payment_items set status='failed'");
 assert.equal((await save('2026-11')).rows[0].result.length,5);
 await db.query("insert into workforce_payout_payment_items values($1,'active','processing','2026-11-01','2026-11-30')",[other]);
 assert.equal((await save('2026-11')).rows[0].result.length,5);
 await db.exec("insert into _lrpw_cache values('employee:open','2026-11',true)");
 await assert.rejects(save('2026-11',['employee:open']),/Payment is processing/);
 assert.equal((await save('2026-12',['employee:open'])).rows[0].result.length,1);
 console.log('PASS directory parity, former/active eligibility, responsibility dates, company scope, single lookup for five people, processing month/partial period/failed payment guards, replay twice.');
} finally {await db.close();}
