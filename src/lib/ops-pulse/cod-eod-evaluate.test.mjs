import test from "node:test";
import assert from "node:assert/strict";
import { evaluateStationEod } from "./cod-eod-evaluate.ts";

const routeAt = Date.parse("2026-12-08T18:00:00+05:30");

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
    storedStation: { lastRtsAlertAt: null, eodCertificateSentAt: null },
    rtsVersion: 1,
    rtsRows: [{ stationCode: "TIRC", trackingId: "TID1", driverId: "DA1", driverName: "Asha", status: "Return pending", rtsValue: 10 }],
    denominationRows: [{ cash_100_count: 2, collected_amount: 150 }],
    expectedCashTotal: 425,
    dayClosureFinalSubmitted: false,
    driverReconDueTime: "21:00",
    now: new Date("2026-12-08T21:05:00+05:30"),
  });

  assert.equal(result.incompleteDue.length, 1);
  assert.equal(result.incompleteDue[0].driverId, "DA1");
  assert.equal(result.missing.due, true);
  assert.equal(result.missing.rows[0].driverId, "DA3");
  assert.equal(result.rtsAlert.due, true);
  assert.equal(result.certificate.due, true);
  assert.equal(result.drivers.find((d) => d.driverId === "DA2").opsPulseStatus, "Completed");
  assert.equal(result.drivers.find((d) => d.driverId === "DA2").sccStatus, "Pending recon");
});

test("grace and completed entries suppress incomplete alerts", () => {
  const result = evaluateStationEod({
    associates: [{ providerEmployeeId: "DA1", name: "Asha", expected: 200, pendingRecon: 0 }],
    expectedByDriver: [],
    entries: [{ providerEmployeeId: "DA1", reconciliationStatus: "Completed", expectedAmount: 200, collectedAmount: 200 }],
    journeys: [{ driverId: "DA1", closed: true, lastStopAt: routeAt }],
    storedDrivers: [],
    storedStation: { lastRtsAlertAt: null, eodCertificateSentAt: null },
    rtsVersion: 1,
    rtsRows: [],
    denominationRows: [{ cash_200_count: 1, collected_amount: 200 }],
    expectedCashTotal: 200,
    dayClosureFinalSubmitted: true,
    driverReconDueTime: "21:00",
    now: new Date("2026-12-08T18:30:00+05:30"),
  });
  assert.equal(result.incompleteDue.length, 0);
  assert.equal(result.rtsAlert.due, false);
  assert.equal(result.certificate.due, false, "before due time");
});
