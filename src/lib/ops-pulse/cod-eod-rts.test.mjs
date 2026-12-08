import test from "node:test";
import assert from "node:assert/strict";
import { rtsPendingAlert, rtsStationCompletion } from "./cod-eod-rts.ts";

test("RTS complete requires rtsVersion 1 and zero rows", () => {
  assert.equal(rtsStationCompletion({ rtsVersion: null, rows: [] }).complete, false);
  assert.equal(rtsStationCompletion({ rtsVersion: 0, rows: [] }).available, false);
  assert.equal(rtsStationCompletion({ rtsVersion: 1, rows: [] }).complete, true);
  assert.equal(rtsStationCompletion({
    rtsVersion: 1,
    rows: [{ stationCode: "TIRC", trackingId: "1", driverId: "D1", driverName: "A", status: "Return pending", rtsValue: 100 }],
  }).pendingCount, 1);
});

test("RTS alerts only after recon due time and respect throttle", () => {
  const completion = rtsStationCompletion({
    rtsVersion: 1,
    rows: [{ stationCode: "TIRC", trackingId: "1", driverId: "D1", driverName: "A", status: "Cash / closure pending", rtsValue: 50 }],
  });
  const now = Date.parse("2026-12-08T21:30:00+05:30");
  assert.equal(rtsPendingAlert({ completion, reconDueReached: false, nowMs: now, lastAlertAt: null }).due, false);
  assert.equal(rtsPendingAlert({ completion, reconDueReached: true, nowMs: now, lastAlertAt: null }).due, true);
  assert.equal(rtsPendingAlert({ completion, reconDueReached: true, nowMs: now, lastAlertAt: now - 5 * 60000 }).due, false);
  assert.equal(rtsPendingAlert({
    completion: rtsStationCompletion({ rtsVersion: 1, rows: [] }),
    reconDueReached: true,
    nowMs: now,
    lastAlertAt: null,
  }).complete, true);
});
