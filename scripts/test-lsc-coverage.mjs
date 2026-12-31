import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {trackedCases,initialCoverage,finishCoverage,canRemind,scanSlot,confirmedHeader,needsRecheck} from "../src/lib/ops-pulse/lsc-coverage.ts";

const first={ticket:"00999999",station:"EXAM",portal_station:null,case_path:"500aaaaaaaaaaaaAAA",month:"2026-10",tid:"001234567890"};
const second={...first,tid:"001234567891",case_path:null};
const q=trackedCases([second,first]);
assert.equal(q.size,1);
assert.equal(q.get(first.ticket).path,first.case_path);
assert.equal(q.get(first.ticket).expected.length,2);
for(const bad of [{station:"OTHER"},{case_path:"https://example.com"},{ticket:"not valid"},{month:"2026-13"},
 {tid:first.tid},{ticket:"00000001",case_path:first.case_path}]){
  assert.throws(()=>trackedCases([first,{...second,...bad}]));
}
const header="Payments-Network Losses-DROP-{00999999}\nStatus\nIn progress\nCategory of support\nPayments\nType of support\nRecoveries/Network Losses\nDate opened\n12 December 2026\nDelivery-station\nEXAM\nDescription\nLoss bucket\nActivities\nCollapse all";
const target=q.get(first.ticket);
assert.equal(confirmedHeader(header,target).resolved,false);
assert.equal(confirmedHeader(header.replace("In progress","Resolved"),target).resolved,true);
for(const key of ["EXAM","00999999","Network Losses\nDate","Payments\nType","Loss bucket"]){
  assert.equal(confirmedHeader(header.replace(key,"wrong"),target),null);
}
function check(extra,exhausted=true){const c={...initialCoverage(),listed:11,pages:2,...extra};finishCoverage(c,exhausted);return c;}
assert.equal(check({}).complete,false);
assert.equal(check({tracked:22}).missing,22);
const good={tracked:1,eligible:2,visible:1,read:1,files:1,verified:1,cached:1};
assert.equal(check(good).complete,true);
for(const bad of [{verified:0},{visible:0},{failed:1},{pendingFiles:1},{unverifiedStations:1},{eligible:3}]){
  assert.equal(check({...good,...bad}).complete,false);
}
assert.equal(check(good,false).complete,false);
assert.equal(needsRecheck({state:"complete",coverage:{read:0,files:0,complete:true}}),true);
assert.equal(needsRecheck({state:"complete",coverage:{read:0,files:0,complete:true,cached:2}}),false);
assert.equal(needsRecheck({state:"reading"}),false);
const row={holds:["no-explicit-verdict","not-resolved"],matches:[]};
const evidence={flags:[],unmatched:[],rows:[row]};
const entry={direct:false,resolved:false};
assert.ok(canRemind(entry,check({tracked:22,visible:1}),false,evidence));
for(const extra of [{direct:true},{resolved:true}])assert.ok(!canRemind({...entry,...extra},check({}),false,evidence));
assert.ok(!canRemind(entry,check({diagnostic:true}),false,evidence));
assert.ok(!canRemind(entry,check({}),true,evidence));
for(const extra of [{rows:[]},{flags:["unmapped-response"]},{unmatched:[{}]},{rows:[{...row,matches:[{}]}]},
  ...["hidden","duplicate","check-station-or-month"].map(h=>({rows:[row,{...row,holds:[h]}]}))])
  assert.ok(!canRemind(entry,check({}),false,{...evidence,...extra}));
const midnight="2027-01-01T00:30:00.000Z";
assert.equal(scanSlot(midnight,null),null);
assert.deepEqual(scanSlot(midnight,"verify"),{slot:"2027-01-01-verify",diagnostic:true});
assert.equal(scanSlot("2027-01-01T14:00:00Z","other"),null);
for(const h of ["09","14","19"])assert.deepEqual(scanSlot("2027-01-01T"+h+":00:00Z",null),
  {slot:"2027-01-01T"+h,diagnostic:false});
const db=new PGlite();
await db.exec("create role anon;create role authenticated;create role service_role;");
const sql=readFileSync("supabase/migrations/20261231173435_lsc_pending_shipments.sql","utf8");
await db.exec(sql);await db.exec(sql);
const insert="insert into nl_lsc_pending_shipments(company_id,month,tid,station,ticket) values('00000000-0000-0000-0000-000000000001','2026-10','001234567890','EXAM','00999999')";
await db.exec(insert);
await assert.rejects(db.exec(insert));
await assert.rejects(db.exec(insert.replace("00999999","bad path")));
for(const role of ["authenticated","anon"]){
  await db.exec("set role "+role);
  await assert.rejects(db.exec("select * from nl_lsc_pending_shipments"));
  await db.exec("reset role");
}
await db.close();
console.log("PASS: tracker, identity, private storage, slot recheck and partial coverage");
