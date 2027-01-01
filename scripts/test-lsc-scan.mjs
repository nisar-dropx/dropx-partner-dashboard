import assert from "node:assert/strict";
import {scanQueue, checkWorkbook} from "../src/lib/ops-pulse/lsc-reader.ts";
import {initialCoverage, confirmedHeader} from "../src/lib/ops-pulse/lsc-coverage.ts";
import {activityDates, reminderPolicy} from "../src/lib/ops-pulse/lsc-reminder.ts";

const now=Date.parse("2027-01-01T00:10:00+05:30");
const first={ticket:"00000001",station:"EXAM",tag:"EXAM",path:"500aaaaaaaaaaaaAAA",expected:["2026-10:630111111111"]};
const second={...first,ticket:"00000002",path:"500bbbbbbbbbbbbAAA",expected:["2026-10:630222222222"]};
const targets=new Map([first,second].map(t=>[t.ticket,t]));
const item=(ticket,overrides={})=>({ticket,station:"EXAM",updated:"1 December 2026",payment:true,loss:true,
  resolved:false,status:"In progress",...overrides});
const resolved={resolved:true,status:"Resolved"};
const listed=[
  item("00000003",resolved), // 31 days ago, no longer active
  item("00000004",{...resolved,updated:"2 December\n2026"}),
  item("00000005"),item("00000006"),
  item("00000007",{payment:false}),item("00000008",{loss:false}),
  item(first.ticket,{...resolved,path:first.path.slice(0,15)}),
  item("00000009",{...resolved,updated:"Unknown"}),
];
const c=initialCoverage();
const queue=scanQueue(new Map(listed.map(x=>[x.ticket,x])),targets,new Map([["00000005",100]]),c,now);
assert.deepEqual(queue.map(e=>e.ticket),[first.ticket,"00000006","00000005",second.ticket,"00000004","00000009"]);
assert.equal(queue[3].direct,true);
assert.equal(c.visible,1);
assert.equal(c.eligible,6);
for(const bad of [{station:"OTHER"},{payment:false},{path:second.path}]){
  const coverage=initialCoverage();
  assert.equal(scanQueue(new Map([[first.ticket,item(first.ticket,bad)]]),new Map([[first.ticket,first]]),
    new Map(),coverage,now).length,0);
  assert.equal(coverage.failed,1);
}
const shipment={month:"2026-10",station:"EXAM",tid:"630111111111",hidden:false};
const check=(rows,e=queue[0])=>checkWorkbook(e,rows,targets);
assert.deepEqual(check([shipment]),{missing:0,mismatch:false,conflicting:false});
assert.ok(check([shipment,shipment]).conflicting);
assert.ok(check([{...shipment,station:"WRNG"}]).mismatch);
assert.ok(check([{...shipment,month:"2026-09"}]).missing);
assert.ok(check([{...shipment,hidden:true}]).missing);
assert.ok(check([shipment],queue[1]).conflicting);
assert.ok(check([shipment],{...queue[0],target:{...first,station:"OTHER"}}).mismatch);
const body=[
  "Payments-Network Losses-DROP-{00000001}", "Case information", "Delivery-station", "EXAM",
  "Created by","DSP","Status","In progress","Category of support","Payments","Type of support",
  "Recoveries/Network Losses","Date opened","15 December 2026","Date closed","N/A","Last updated","22 December 2026",
  "Description","EXAM has received multiple TIDs under the loss bucket.","Attachments","Report.xlsx",
  "Activities","Collapse all","DSP commented","Dec 31, 2026","Question:","Any update?",
  "Amazon response","Dec 17, 2026","We have received your case and we are working on it."
].join("\n\n");
assert.equal(confirmedHeader(body,first).status,"In progress");
assert.deepEqual(activityDates(body),{lastAmazonOn:"2026-12-17",lastDropxOn:"2026-12-31"});
assert.equal(reminderPolicy(body,first.ticket,now,0),"cooldown");
console.log("PASS: LSC queue, date cutoff, stale list date, alternate links, workbook mismatches and collision holds");
