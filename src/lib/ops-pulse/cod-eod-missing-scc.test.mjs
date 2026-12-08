import test from "node:test";
import assert from "node:assert/strict";
import { missingFromSccDrivers, missingSccAlert, sccStatusForAssociate } from "./cod-eod-missing-scc.ts";

test("missing SCC drivers exclude access points and zero-amount rows", () => {
  const rows = missingFromSccDrivers([
    { driverId: "100", driverName: "Asha", amount: 120.456, mappedToActiveDriver: false },
    { driverId: "100", driverName: "Asha", amount: 10, mappedToActiveDriver: false },
    { driverId: "AP1", driverName: "Locker", amount: 50, mappedToActiveDriver: false, isAccessPoint: true },
    { driverId: "200", driverName: "Mapped", amount: 80, mappedToActiveDriver: true },
    { driverId: "300", driverName: "Zero", amount: 0.01, mappedToActiveDriver: false },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].driverId, "100");
  assert.equal(rows[0].amount, 130.46);
});

test("missing SCC alert fires once per DA id", () => {
  const candidates = missingFromSccDrivers([
    { driverId: "1", driverName: "One", amount: 10, mappedToActiveDriver: false },
    { driverId: "2", driverName: "Two", amount: 20, mappedToActiveDriver: false },
  ]);
  const first = missingSccAlert({ candidates, alreadyAlertedIds: new Set() });
  assert.equal(first.due, true);
  assert.equal(first.rows.length, 2);
  const second = missingSccAlert({ candidates, alreadyAlertedIds: new Set(["1", "2"]) });
  assert.equal(second.due, false);
});

test("SCC status maps pending recon and missing roster", () => {
  assert.equal(sccStatusForAssociate({ pendingRecon: 0, foundOnRoster: true, missingFromScc: false }), "Cash recon");
  assert.equal(sccStatusForAssociate({ pendingRecon: 12, foundOnRoster: true, missingFromScc: false }), "Pending recon");
  assert.equal(sccStatusForAssociate({ pendingRecon: 0, foundOnRoster: false, missingFromScc: true }), "Missing from SCC");
});
