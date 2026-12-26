import test from "node:test";
import assert from "node:assert/strict";
import { evaluateStationEod, isOdCgWarRoomPaused } from "./cod-eod-evaluate.ts";
import { COD_EOD_STAGE_GRACE_MS } from "./cod-eod-stages.ts";

const routeAt = Date.parse("2026-12-08T18:00:00+05:30");
const emptyStation = {
  lastRtsAlertAt: null,
  eodCertificateSentAt: null,
  cashSubmittedAt: null,
  driverClearedAt: null,
  lastDriverValidationAlertAt: null,
  lastDepositSummaryAlertAt: null,
};

test("station evaluation wires incomplete, missing SCC, RTS and certificate decisions", () => {
  const result = evaluateStationEod({
    associates: [
      { providerEmployeeId: "DA1", name: "Asha", expected: 200, pendingRecon: 0 },
      { providerEmployeeId: "DA2", name: "Bala", expected: 150, pendingRecon: 20 },
    ],
    expectedByDriver: [
      { driverId: "DA3", driverName: "Missing", amount: 75, mappedToActiveDriver: false },
      { driverId: "LOCKER", driverName: "Store", amount: 40, mappedToActiveDriver: false, isAccessPoint: true },
    ],
    entries: [
      { providerEmployeeId: "DA2", reconciliationStatus: "Completed", expectedAmount: 150, collectedAmount: 150 },
    ],
    journeys: [
      { driverId: "DA1", closed: true, lastStopAt: routeAt },
      { driverId: "DA2", closed: true, lastStopAt: routeAt },
    ],
    storedDrivers: [],
    storedStation: emptyStation,
    rtsVersion: 1,
    rtsRows: [{ stationCode: "TIRC", trackingId: "TID1", driverId: "DA1", driverName: "Asha", status: "Return pending", rtsValue: 10 }],
    denominationRows: [{ cash_100_count: 2, collected_amount: 150 }],
    expectedCashTotal: 425,
    dayClosureFinalSubmitted: false,
    cashSubmittedAtLive: null,
    driverCheckStatus: "Not run",
    depositCheckStatus: "Locked",
    driverReconDueTime: "21:00",
    now: new Date("2026-12-08T21:05:00+05:30"),
  });

  assert.equal(result.incompleteDue.length, 1);
  assert.equal(result.incompleteDue[0].driverId, "DA1");
  assert.equal(result.missing.due, true);
  assert.equal(result.missing.rows[0].driverId, "DA3");
  assert.equal(result.rtsAlert.due, true);
  assert.equal(result.certificate.due, false, "waits for final submit & RTS clear until pre-midnight cutoff");
  assert.equal(result.drivers.find((d) => d.driverId === "DA2").opsPulseStatus, "Completed");
  assert.equal(result.drivers.find((d) => d.driverId === "DA2").sccStatus, "Pending recon");
  assert.equal(result.stages.driverValidationAlert.due, false);
});

test("grace and completed entries suppress incomplete alerts", () => {
  const result = evaluateStationEod({
    associates: [{ providerEmployeeId: "DA1", name: "Asha", expected: 200, pendingRecon: 0 }],
    expectedByDriver: [],
    entries: [{ providerEmployeeId: "DA1", reconciliationStatus: "Completed", expectedAmount: 200, collectedAmount: 200 }],
    journeys: [{ driverId: "DA1", closed: true, lastStopAt: routeAt }],
    storedDrivers: [],
    storedStation: emptyStation,
    rtsVersion: 1,
    rtsRows: [],
    denominationRows: [{ cash_200_count: 1, collected_amount: 200 }],
    expectedCashTotal: 200,
    dayClosureFinalSubmitted: true,
    cashSubmittedAtLive: null,
    driverCheckStatus: "Passed",
    depositCheckStatus: "Passed",
    driverReconDueTime: "21:00",
    now: new Date("2026-12-08T18:30:00+05:30"),
  });
  assert.equal(result.incompleteDue.length, 0);
  assert.equal(result.rtsAlert.due, false);
  assert.equal(result.certificate.due, false, "before due time");
});

test("cash sheet submit stops DA incomplete nags and starts 30m driver-validation clock", () => {
  const cashAt = Date.parse("2026-12-08T19:00:00+05:30");
  const before = evaluateStationEod({
    associates: [{ providerEmployeeId: "DA1", name: "Asha", expected: 200, pendingRecon: 0 }],
    expectedByDriver: [],
    entries: [],
    journeys: [{ driverId: "DA1", closed: true, lastStopAt: routeAt }],
    storedDrivers: [],
    storedStation: emptyStation,
    rtsVersion: 1,
    rtsRows: [],
    denominationRows: [],
    expectedCashTotal: 200,
    dayClosureFinalSubmitted: false,
    cashSubmittedAtLive: cashAt,
    driverCheckStatus: "Pending",
    depositCheckStatus: "Locked",
    driverReconDueTime: "21:00",
    now: new Date(cashAt + COD_EOD_STAGE_GRACE_MS - 60_000),
  });
  assert.equal(before.incompleteDue.length, 0, "cash submitted → no DA incomplete nags");
  assert.equal(before.stages.driverValidationAlert.due, false);

  const due = evaluateStationEod({
    associates: [{ providerEmployeeId: "DA1", name: "Asha", expected: 200, pendingRecon: 0 }],
    expectedByDriver: [],
    entries: [],
    journeys: [{ driverId: "DA1", closed: true, lastStopAt: routeAt }],
    storedDrivers: [],
    storedStation: { ...emptyStation, cashSubmittedAt: cashAt },
    rtsVersion: 1,
    rtsRows: [],
    denominationRows: [],
    expectedCashTotal: 200,
    dayClosureFinalSubmitted: false,
    cashSubmittedAtLive: cashAt,
    driverCheckStatus: "Pending",
    depositCheckStatus: "Locked",
    driverReconDueTime: "21:00",
    now: new Date(cashAt + COD_EOD_STAGE_GRACE_MS),
  });
  assert.equal(due.stages.driverValidationAlert.due, true);
  assert.equal(due.stages.depositSummaryAlert.due, false);
});

test("cash submit stamp sticks when snapshot parse blanks but status stays Submitted", () => {
  const cashAt = Date.parse("2026-12-08T19:00:00+05:30");
  const kept = evaluateStationEod({
    associates: [{ providerEmployeeId: "DA1", name: "Asha", expected: 200, pendingRecon: 0 }],
    expectedByDriver: [],
    entries: [],
    journeys: [{ driverId: "DA1", closed: true, lastStopAt: routeAt }],
    storedDrivers: [],
    storedStation: { ...emptyStation, cashSubmittedAt: cashAt },
    rtsVersion: 1,
    rtsRows: [],
    denominationRows: [],
    expectedCashTotal: 200,
    dayClosureFinalSubmitted: false,
    cashSubmittedAtLive: null,
    cashSubmissionStatus: "Submitted",
    driverCheckStatus: "Pending",
    depositCheckStatus: "Locked",
    driverReconDueTime: "21:00",
    now: new Date(cashAt + COD_EOD_STAGE_GRACE_MS),
  });
  assert.equal(kept.stages.cashSubmittedAt, cashAt);
  assert.equal(kept.incompleteDue.length, 0);
  assert.equal(kept.stages.driverValidationAlert.due, true);

  const rolledBack = evaluateStationEod({
    associates: [{ providerEmployeeId: "DA1", name: "Asha", expected: 200, pendingRecon: 0 }],
    expectedByDriver: [],
    entries: [],
    journeys: [{ driverId: "DA1", closed: true, lastStopAt: routeAt }],
    storedDrivers: [],
    storedStation: { ...emptyStation, cashSubmittedAt: cashAt },
    rtsVersion: 1,
    rtsRows: [],
    denominationRows: [],
    expectedCashTotal: 200,
    dayClosureFinalSubmitted: false,
    cashSubmittedAtLive: null,
    cashSubmissionStatus: "Draft",
    driverCheckStatus: "Pending",
    depositCheckStatus: "Locked",
    driverReconDueTime: "21:00",
    now: new Date(cashAt + COD_EOD_STAGE_GRACE_MS),
  });
  assert.equal(rolledBack.stages.cashSubmittedAt, null);
});

test("driver clear starts 30m deposit & summary clock", () => {
  const cashAt = Date.parse("2026-12-08T18:00:00+05:30");
  const clearedAt = Date.parse("2026-12-08T19:00:00+05:30");
  const due = evaluateStationEod({
    associates: [{ providerEmployeeId: "DA1", name: "Asha", expected: 200, pendingRecon: 0 }],
    expectedByDriver: [],
    entries: [{ providerEmployeeId: "DA1", reconciliationStatus: "Completed", expectedAmount: 200, collectedAmount: 200 }],
    journeys: [{ driverId: "DA1", closed: true, lastStopAt: routeAt }],
    storedDrivers: [],
    storedStation: {
      ...emptyStation,
      cashSubmittedAt: cashAt,
      driverClearedAt: clearedAt,
    },
    rtsVersion: 1,
    rtsRows: [],
    denominationRows: [{ cash_200_count: 1, collected_amount: 200 }],
    expectedCashTotal: 200,
    dayClosureFinalSubmitted: false,
    cashSubmittedAtLive: cashAt,
    driverCheckStatus: "Passed",
    depositCheckStatus: "Not run",
    driverReconDueTime: "21:00",
    now: new Date(clearedAt + COD_EOD_STAGE_GRACE_MS),
  });
  assert.equal(due.stages.driverValidationAlert.due, false);
  assert.equal(due.stages.depositSummaryAlert.due, true);
});

test("OD & CG war rooms are paused on 2026-12-10 and auto-resume from 2026-12-11", () => {
  assert.equal(isOdCgWarRoomPaused({ stationCode: "RPRN", businessDate: "2026-12-10" }), true);
  assert.equal(isOdCgWarRoomPaused({ stationCode: "JDBD", businessDate: "2026-12-10" }), true);
  assert.equal(isOdCgWarRoomPaused({ stationCode: "NEWX", state: "Odisha", businessDate: "2026-12-10" }), true);
  assert.equal(isOdCgWarRoomPaused({ stationCode: "NEWY", state: "Chhattisgarh", businessDate: "2026-12-10" }), true);
  // Resumes automatically tomorrow
  assert.equal(isOdCgWarRoomPaused({ stationCode: "RPRN", businessDate: "2026-12-11" }), false);
  assert.equal(isOdCgWarRoomPaused({ stationCode: "NEWX", state: "Odisha", businessDate: "2026-12-11" }), false);
  // KL / AP unaffected today
  assert.equal(isOdCgWarRoomPaused({ stationCode: "KLZA", state: "Kerala", businessDate: "2026-12-10" }), false);
  assert.equal(isOdCgWarRoomPaused({ stationCode: "TIRC", state: "Andhra Pradesh", businessDate: "2026-12-10" }), false);
  // Test mode still allowed
  assert.equal(isOdCgWarRoomPaused({ stationCode: "RPRN", businessDate: "2026-12-10", testMode: true }), false);
});

const cashCase=(at,changes={})=>evaluateStationEod({
  associates:[], expectedByDriver:[], entries:[], journeys:[], storedDrivers:[], storedStation:emptyStation,
  rtsVersion:1, rtsRows:[], denominationRows:[], expectedCashTotal:500,
  dayClosureFinalSubmitted:false, cashSubmittedAtLive:null, driverCheckStatus:'Pending',
  depositCheckStatus:'Locked', driverReconDueTime:'21:00', now:new Date(at), ...changes,
});
const missingRow=id=>({driverId:id,driverName:id,amount:100,mappedToActiveDriver:false});
const min=60000;
test('station SCC bursts batch fresh IDs, drop cleared IDs and never suppress the first warning or closing',()=>{
 const t=Date.parse('2026-12-26T09:30:00+05:30');
 const prior={driverId:'a',missingSccAlertedAt:t,lastIncompleteAlertAt:null,routeCompletedAt:null};
 const sample={storedDrivers:[prior],expectedByDriver:['a','b','c'].map(missingRow)};
 assert.equal(cashCase(t,{expectedByDriver:[missingRow('a')]}).urgentMissing,true);
 assert.equal(cashCase(t+15*min,sample).missing.due,false);
 assert.deepEqual(cashCase(t+45*min,sample).missing.rows,[]);
 const due=cashCase(t+60*min,{...sample,expectedByDriver:['a','c','d'].map(missingRow)});
 assert.equal(due.urgentMissing,false);
 assert.deepEqual(due.missing.rows.map(r=>r.driverId),['c','d']);
 const close=Date.parse('2026-12-26T20:30:00+05:30');
 assert.equal(cashCase(close,{...sample,storedDrivers:[{...prior,missingSccAlertedAt:close-15*min}]}).urgentMissing,true);
});
test('staggered route closures share a station reminder, respect individual limits and stop at final submission',()=>{
 const t=routeAt+60*min;
 const data={
   associates:['a','b'].map(id=>({providerEmployeeId:id,name:id,expected:100,pendingRecon:100})),
   journeys:['a','b'].map(id=>({driverId:id,closed:true,lastStopAt:routeAt})),
   storedDrivers:[{driverId:'a',routeCompletedAt:routeAt,lastIncompleteAlertAt:t,incompleteAlertCount:1,missingSccAlertedAt:null}],
 };
 assert.equal(cashCase(t+15*min,data).incompleteDue.length,0);
 assert.deepEqual(cashCase(t+60*min,data).incompleteDue.map(d=>d.driverId),['b']);
 assert.equal(cashCase(t+15*min,{...data,expectedByDriver:[missingRow('c')]}).incompleteDue.length,1);
 assert.equal(cashCase(t+120*min,{...data,dayClosureFinalSubmitted:true}).incompleteDue.length,0);
});
