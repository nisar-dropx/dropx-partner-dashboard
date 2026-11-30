import test from "node:test";
import assert from "node:assert/strict";
import {
  stockSummary,
  stockChanges,
  validScannerBurst,
  validateStockCapture,
  auditOversight, maskAuditTid, shipmentAge, auditFinding, auditEvidenceReusable,
} from "./physical-audit-policy.ts";
import {auditViewResponse,auditScanResponse,auditToken} from "./physical-audit-privacy.ts";
test("temporary Amazon detail failures expire instead of being cached forever",()=>{
 const now=Date.parse("2026-11-30T12:00:00Z");
 assert.equal(auditEvidenceReusable(undefined,now),false);
 assert.equal(auditEvidenceReusable({data:{status:"unavailable"},fetched_at:"2026-11-30T11:59:00Z"},now),true);
 assert.equal(auditEvidenceReusable({data:{status:"unavailable"},fetched_at:"2026-11-30T11:50:00Z"},now),false);
 assert.equal(auditEvidenceReusable({data:{status:"found"},fetched_at:"2026-11-30T11:50:00Z"},now),true);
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
test("outstanding custody and post-cutoff movement prevent a false clean audit",()=>{
 const s=stockSummary([],[]),c={arrived:[],moved:[],openRoutes:[],review:[]};
 assert.equal(auditFinding(s,0,c),"matched");
 for(const key of ["moved","openRoutes","review"]) assert.equal(auditFinding(s,0,{...c,[key]:[{}]}),"discrepancies");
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
