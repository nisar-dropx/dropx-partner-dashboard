import { PGlite } from "@electric-sql/pglite";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const migration = readFileSync(new URL("../../supabase/migrations/20261221093000_workforce_readiness_sources.sql", import.meta.url), "utf8");

test("readiness migration is repeatable, station scoped and counts only residual units", async () => {
  const db = new PGlite();
  const company = "00000000-0000-0000-0000-000000000001", other = company.replace(/1$/, "2");
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table stations(id uuid,company_id uuid,station_code text,is_active boolean,hide_from_location_list boolean);
      create table cps_shipment_daily(id int,company_id uuid,station_code text,work_date date,client text,
        provider_employee_id text,total_delivery numeric,c_return numeric,mfn numeric,mfn_return numeric);
      create table delivered_shipment_facts(company_id uuid,station_code text,work_date date,final_state text,tracking_id text);
      create table workforce_payout_shipment_facts(id int,company_id uuid,station_code text,work_date date);
      create table workforce_worked_id_shares(company_id uuid,review_id int,source_shipment_id int,quantities jsonb);
      create table workforce_worked_id_reviews(company_id uuid,id int,decision text);
      create table nl_loss_sources(company_id uuid,recovery_policy jsonb);
      insert into stations values ('${company}','${company}','A',true,null),('${other}','${company}','B',true,false),
        ('${company}','${other}','C',true,false),('${company}','${company}','D',true,true);
      insert into delivered_shipment_facts select '${company}',s,'2020-01-01','DELIVERED','T' from unnest(array['A','A','B','C','D']) as s;
      insert into delivered_shipment_facts values ('${other}','A','2020-01-01','DELIVERED','bad'),('${company}','A','2020-01-02','DELIVERED','seen');
      insert into cps_shipment_daily values
        (1,'${company}','A','2020-01-02','Amazon','One',10,1,0,0),
        (2,'${company}','A','2020-01-02','Amazon','Two',5,0,0,0),
        (3,'${company}','A','2020-01-02','Amazon','Three',2,0,0,0),
        (4,'${company}','A','2019-12-03','Flipkart','Four',9,0,0,0);
      insert into workforce_payout_shipment_facts values (3,'${company}','A','2020-01-02');
      insert into workforce_worked_id_reviews values ('${company}',1,'worked'),('${company}',2,'absent');
      insert into workforce_worked_id_shares values
        ('${company}',1,1,'{"total_delivery":7}'),('${company}',2,1,'{"total_delivery":3}'),
        ('${company}',1,2,'{"total_delivery":5}');
      insert into nl_loss_sources values ('${other}','{"require_loss_payment_clearance":false}');
    `);
    await db.exec(migration);
    await db.exec(migration);
    const check = async ids => (await db.query("select workforce_payout_readiness_sources($1,'2020-01-13',$2) result", [company,ids])).rows[0].result;
    const result = await check([company]);
    assert.equal(result.clearanceOff, false);
    assert.deepEqual(result.gaps.map(g => [g.kind, g.station, g.units]), [["detail","A",1],["excluded","A",4],["prior","A",null]]);
    assert.deepEqual((await check([])).gaps, []);
    assert.equal((await check(null)).gaps.length,4);
    await db.exec("set role authenticated");
    await assert.rejects(check(null), /permission denied/);
  } finally { await db.close(); }
});
