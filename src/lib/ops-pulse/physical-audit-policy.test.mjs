import test from "node:test";
import assert from "node:assert/strict";
import {
  stockSummary,
  stockChanges,
  validScannerBurst,
  validateStockCapture,
  auditOversight, maskAuditTid, shipmentAge, auditFinding, auditEvidenceReusable,
  shipmentAuditReconciliation, validScannerTerminator, auditCustodyStatus, auditCustodyGroups,
} from "./physical-audit-policy.ts";
test("station reconciliation uses immutable scan evidence, includes extras and ignores duplicate scans", () => {
 const now=Date.parse("2026-12-01T10:00:00Z");
 const item=tid=>({tid,kind:"expected",state:"RECEIVED",value:10,updatedAt:null,driverId:null});
 const view={audit:{id:"source1",company_id:"company",location_id:"location",status:"completed",completed_at:"2026-12-01T09:00:00Z",station_code:"TEST",created_by_name:"Auditor",source_at:"2026-12-01T08:00:00Z",completion:{summary:{expected:999}}},items:[item("1001"),item("1002")],events:[{kind:"scan",tracking_id:"1001"},{kind:"scan",tracking_id:"1001",duplicate:true},{kind:"scan",tracking_id:"1003"},{kind:"label"},{kind:"check",data:{capture:{complete:true,rows:[item("1001"),{...item("1004"),kind:"route"}]},changes:{moved:[item("1002")]}}}]};
 const target={companyId:"company",locationId:"location"};
 const linked=shipmentAuditReconciliation(view,target,now);
 assert.deepEqual(linked.scanned,["1001","1003"]);
 assert.equal(linked.source.expected,2); assert.equal(linked.source.available,2);
 assert.equal(linked.source.matched,1); assert.equal(linked.source.missing,1); assert.equal(linked.source.extra,1);
 assert.equal(linked.source.custody,1); assert.equal(linked.source.movements,1); assert.equal(linked.source.labels,1);
 assert.throws(()=>shipmentAuditReconciliation(view,{...target,companyId:"other"},now),/station/);
 assert.throws(()=>shipmentAuditReconciliation(view,{...target,locationId:"other"},now),/station/);
 for(const status of ["scanning","cancelled"]) assert.throws(()=>shipmentAuditReconciliation({...view,audit:{...view.audit,status}},target,now),/Complete/);
 assert.throws(()=>shipmentAuditReconciliation(view,target,now+13*3600000),/12 hours/);
 assert.throws(()=>shipmentAuditReconciliation(view,{...target,startedAt:"2026-12-01T09:00:00Z"},now),/predates/);
 assert.equal(shipmentAuditReconciliation(view,{...target,startedAt:"2026-12-01T08:15:00Z"},now).source.expected,2);
 assert.equal(shipmentAuditReconciliation(view,{...target,savedSourceId:"source1"},now+13*3600000).source.id,"source1");
 assert.throws(()=>shipmentAuditReconciliation({...view,events:[]},target,now),/closing check/);
});
test("Enter confirms only a fresh scanner burst", () => {
 assert.equal(validScannerTerminator(1000,1010),true);
 assert.equal(validScannerTerminator(1000,1150),true);
 assert.equal(validScannerTerminator(1000,1151),false);
 assert.equal(validScannerTerminator(undefined,1010),false);
 assert.equal(validScannerTerminator(1010,1000),false);
});
import {auditViewResponse,auditScanResponse,auditToken} from "./physical-audit-privacy.ts";
import {auditReportRange,auditReportDay,auditReportFilter,auditReportTotals,auditReportDays,emptyAuditReportFilters} from "./physical-audit-history.ts";
test("report date range includes the full IST day and rejects malformed or excessive ranges",()=>{
 assert.deepEqual(auditReportRange("2026-11-30","2026-12-01"),{start:"2026-11-29T18:30:00.000Z",end:"2026-12-01T18:30:00.000Z"});
 assert.equal(auditReportDay("2026-11-30T19:00:00Z"),"2026-12-01");
 for(const pair of [["2026-02-30","2026-03-01"],["2026-12-01","2026-11-30"],["2024-01-01","2026-01-01"]])assert.throws(()=>auditReportRange(...pair));
});
test("report filters are OR within and AND across, and daily totals count completed audits only",()=>{
 const row={id:"a",station:"A",auditor:"One",auditorId:"one",cluster:"Manager",clusters:["cm1"],day:"2026-11-30",status:"completed",result:"discrepancies",expected:10,available:8,missing:2,extra:0};
 const rows=[row,{...row,id:"b",station:"B",clusters:["cm2"],auditorId:"two",day:"2026-12-01",status:"scanning",result:"scanning",expected:null,available:null,missing:null},{...row,id:"c",station:"C",clusters:["cm1","cm3"],result:"matched",missing:0,available:10}];
 const f={...emptyAuditReportFilters(),stations:["A","B"],clusters:["cm1"]};
 assert.deepEqual(auditReportFilter(rows,f).map(r=>r.id),["a"]);
 assert.deepEqual(auditReportFilter(rows,f,"stations").map(r=>r.id),["a","c"]);
 assert.equal(auditReportFilter(rows,{...f,stations:["not-in-scope"]}).length,0);
 assert.equal(auditReportFilter(rows,{...emptyAuditReportFilters(),search:"manager",statuses:["scanning"]}).length,1);
 const totals=auditReportTotals(rows);assert.equal(totals.audits,3);assert.equal(totals.completed,2);assert.equal(totals.expected,20);assert.equal(totals.available,18);assert.equal(totals.discrepancies,1);
 const days=auditReportDays(rows);assert.equal(days[0].day,"2026-12-01");assert.equal(days[0].completed,0);assert.equal(days[1].completed,2);
});
test("temporary Amazon detail failures expire instead of being cached forever",()=>{
 const now=Date.parse("2026-11-30T12:00:00Z");
 assert.equal(auditEvidenceReusable(undefined,now),false);
 assert.equal(auditEvidenceReusable({data:{status:"unavailable"},fetched_at:"2026-11-30T11:59:00Z"},now),true);
 assert.equal(auditEvidenceReusable({data:{status:"unavailable"},fetched_at:"2026-11-30T11:50:00Z"},now),false);
 assert.equal(auditEvidenceReusable({data:{status:"found"},fetched_at:"2026-11-30T11:50:00Z"},now),true);
 assert.equal(auditEvidenceReusable({data:{status:"found"},fetched_at:"2026-11-30T11:50:00Z"},now,true),false);
 assert.equal(auditEvidenceReusable({data:{status:"found"},fetched_at:"2026-11-30T11:59:00Z"},now,true),true);
 assert.equal(auditEvidenceReusable({data:{status:"found"},fetched_at:"2026-11-30T12:01:00Z"},now,true),false);
});
test("station scope does not grant oversight; single-station cluster manager does",()=>{
 assert.equal(auditOversight({roleCode:"OPERATIONS_LOCATION",hasAllLocationAccess:true}),false);
 assert.equal(auditOversight({roleCode:"OPERATIONS_STM",hasAllLocationAccess:true}),false);
 assert.equal(auditOversight({roleCode:"OPERATIONS_CLM",hasAllLocationAccess:false}),true);
 assert.equal(auditOversight({roleCode:"OPERATIONS_MANAGING_PARTNER"}),true);
 assert.equal(maskAuditTid("372233445566"),"XXXXXXXXX566");
});
test("blind responses remove TIDs from nested captures, checks, completion and scan acknowledgements; cancellation cannot unlock",()=>{
 process.env.SUPABASE_SERVICE_ROLE_KEY="unit-test-only-key";
 const tid="372233445566",r={tid,state:"RECEIVED",kind:"expected",value:10,updatedAt:null,driverId:null};
 const access={auth:{roleCode:"OPERATIONS_LOCATION"}},check={arrived:[r],moved:[r],openRoutes:[{...r,kind:"route"}],review:[]};
 const v={audit:{id:"audit-1",status:"scanning",baseline:{rows:[r]},completion:{summary:{missing:[r]},remarks:"Closed"}},items:[r],canEdit:true,events:[{id:"a",kind:"scan",tracking_id:tid,data:{}},{id:"b",kind:"check",data:{capture:{rows:[r]},changes:check}}]};
 const out=auditViewResponse(v,access);
 assert.equal(JSON.stringify(out).includes(tid),false);
 assert.equal(out.items[0].tid,out.events[0].tracking_id);
 assert.equal(out.items[0].displayTid,"XXXXXXXXX566");
 assert.equal(out.canExport,false);
 assert.equal(auditViewResponse({...v,audit:{...v.audit,status:"cancelled"}},access).canExport,false);
 assert.equal(auditViewResponse({...v,audit:{...v.audit,status:"completed"}},access).items[0].tid,tid);
 assert.equal(auditViewResponse(v,{auth:{roleCode:"OPERATIONS_CLM"}}).items[0].tid,tid);
 assert.equal(JSON.stringify(auditScanResponse(v.events[0],"audit-1",access.auth)).includes(tid),false);
 assert.notEqual(auditToken("audit-1",tid),auditToken("audit-2",tid));
});
test("ageing needs explicit local receipt; arbitrary updates and later departures never establish dwell",()=>{
 const cutoff="2026-11-30T12:00:00Z";
 assert.equal(shipmentAge([{state:"DELIVERY_FAILED",time:"2026-11-25T12:00:00Z",source:"GDRD"}],"GDRD",cutoff).ageDays,null);
 const history=[{state:"RECEIVED",time:"2026-11-27T12:00:00Z",destination:"GDRD"}];
 assert.equal(shipmentAge(history,"GDRD",cutoff).ageDays,3);
 assert.equal(shipmentAge(history,"TLPB",cutoff).ageDays,null);
 assert.equal(shipmentAge([...history,{state:"OUT_FOR_DELIVERY",time:"2026-11-28T12:00:00Z",source:"GDRD"}],"GDRD",cutoff).ageDays,null);
 assert.equal(shipmentAge([...history,{state:"RECEIVED",time:"2026-12-01T12:00:00Z",destination:"GDRD"}],"GDRD",cutoff).ageDays,3);
});
test("station users see RTS and road IDs but expected shipments and source conflicts stay masked",()=>{
 process.env.SUPABASE_SERVICE_ROLE_KEY="unit-test-only-key";
 const capturedAt='2026-12-01T06:00:00Z';
 const expected={tid:'123456789001',kind:'expected',state:'RECEIVED',updatedAt:capturedAt,value:null,driverId:null};
 const road={...expected,tid:'123456789002',kind:'route',state:'OUT_FOR_DELIVERY'};
 const rts={...road,tid:'123456789003',state:'DELIVERY_FAILED',updatedAt:'2026-11-30T06:00:00Z'};
 const conflict={...road,tid:'123456789004',kind:'review'};
 const capture={rows:[expected,road,rts,conflict],capturedAt};
 const v={audit:{id:'test-audit',status:'scanning',baseline:capture,source_at:capturedAt},items:[expected],canEdit:true,events:[]};
 const output=auditViewResponse(v,{auth:{roleCode:'OPERATIONS_LOCATION'}});
 assert.equal(output.blind,true);assert.equal(output.canExport,false);
 assert.notEqual(output.items[0].tid,expected.tid);
 assert.deepEqual(output.custody.slice(0,2).map(r=>r.tid),[road.tid,rts.tid]);
 assert.notEqual(output.custody[2].tid,conflict.tid);
 assert.equal(output.custodyCapturedAt,capturedAt);
 const newer='2026-12-02T06:00:00Z';
 const checked=auditViewResponse({...v,events:[{id:'check',kind:'check',data:{capture:{...capture,capturedAt:newer}}}]},{auth:{roleCode:'OPERATIONS_LOCATION'}});
 assert.equal(checked.custodyCapturedAt,newer);
});
test("route custody is advisory; physical movements and source conflicts remain findings",()=>{
 const s=stockSummary([],[]),c={arrived:[],moved:[],openRoutes:[],review:[]};
 assert.equal(auditFinding(s,0,c),"matched");
 assert.equal(auditFinding(s,0,{...c,openRoutes:[{}]}),"matched");
 for(const key of ["moved","review"]) assert.equal(auditFinding(s,0,{...c,[key]:[{}]}),"discrepancies");
});
test("custody separates current-day road, RTS and older routes using IST capture dates",()=>{
 const cutoff='2026-12-01T15:00:00Z';
 const row={tid:'1111',kind:'route',state:'IN_TRANSIT',updatedAt:'2026-12-01T02:00:00Z',driverId:'A1',driverName:'One'};
 assert.equal(auditCustodyStatus(row,cutoff).category,'road');
 for(const state of ['DELIVERY_FAILED','DELIVERY_REJECTED','IN_TRANSIT_CUSTOMER_TO_DS','PICKUP_DONE']) assert.equal(auditCustodyStatus({...row,state},cutoff).category,'rts');
 const old=auditCustodyStatus({...row,updatedAt:'2026-11-30T18:29:59Z'},cutoff);
 assert.equal(old.category,'rts');assert.equal(old.age,1);assert.match(old.label,/unconfirmed/);
 assert.equal(auditCustodyStatus({...row,updatedAt:'2026-11-30T18:30:00Z'},cutoff).category,'road');
 for(const updatedAt of [null,'invalid','2026-12-02T02:00:00Z']) assert.equal(auditCustodyStatus({...row,updatedAt},cutoff).category,'review');
 assert.equal(auditCustodyStatus({...row,kind:'review'},cutoff).category,'review');
 const groups=auditCustodyGroups([row,row,{...row,tid:'2222',state:'DELIVERY_FAILED'},{...row,tid:'3333',driverId:'A2'},{...row,tid:'4444',driverId:null,driverName:null}],cutoff);
 assert.equal(groups.length,4); // same name with distinct IDs never merges; one associate may appear in both sections
 assert.equal(groups.reduce((n,g)=>n+g.rows.length,0),4);
 assert.equal(groups.filter(g=>g.category==='road'&&!g.key.endsWith(':unassigned')).length,2);
});
const item = (tid, value = 100) => ({
  tid,
  state: "Received (DS -> Customer)",
  kind: "expected",
  value,
  updatedAt: null,
  driverId: null,
});
test("duplicate scan never clears two parcels; unknown value never becomes a known zero", () => {
  const s = stockSummary(
    [item("1111"), item("2222", null)],
    [{ tracking_id: "1111" }, { tracking_id: "1111" }, { tracking_id: "3333" }],
  );
  assert.equal(s.matched, 1);
  assert.equal(s.scanned, 2);
  assert.equal(s.missing.length, 1);
  assert.equal(s.unknownValues, 1);
  assert.deepEqual(s.extra, ["3333"]);
});
test("new OOR state or disappearance cannot shrink a frozen audit list", () => {
  const before = [item("1111"), item("2222")],
    after = [{ ...item("1111"), kind: "route" }, item("3333")];
  const c = stockChanges(before, after);
  assert.equal(c.moved.length, 2);
  assert.equal(c.arrived.length, 1);
  assert.equal(c.openRoutes.length, 1);
  assert.equal(stockSummary(before, []).missing.length, 2);
});
test("manual, pasted or incomplete scanner bursts rejected; scanner timing accepted", () => {
  assert.equal(validScannerBurst("372233445566", Array(11).fill(8)), true);
  assert.equal(validScannerBurst("372233445566", []), false);
  assert.equal(validScannerBurst("372233445566", Array(11).fill(180)), false);
  assert.equal(validScannerBurst("SHIPMENT", Array(7).fill(8)), false);
  assert.equal(validScannerBurst("3722", [0, 0, NaN]), false);
});
test("a zero inventory needs a complete, fresh, correctly scoped source", () => {
  const now = Date.parse("2026-11-30T15:00:00Z"),
    c = {
      station: "TLPB",
      complete: true,
      rows: [],
      statuses: ["Received"],
      startedAt: new Date(now - 1000).toISOString(),
      capturedAt: new Date(now).toISOString(),
    };
  assert.doesNotThrow(() => validateStockCapture(c, "TLPB", now));
  for (const bad of [{...item('1111'),value:-1},{...item('1111'),value:NaN},{...item('1111'),state:''},{...item('1111'),updatedAt:'invalid'},{...item('1111'),updatedAt:new Date(now+60000).toISOString()}]) {
    assert.throws(() => validateStockCapture({...c,rows:[bad]},'TLPB',now));
  }
  assert.throws(() =>
    validateStockCapture({ ...c, complete: false }, "TLPB", now),
  );
  assert.throws(() => validateStockCapture(c, "QLDA", now));
  assert.throws(() => validateStockCapture(c, "TLPB", now + 180001));
  assert.throws(() =>
    validateStockCapture(
      { ...c, rows: [item("1111"), item("1111")] },
      "TLPB",
      now,
    ),
  );
});
