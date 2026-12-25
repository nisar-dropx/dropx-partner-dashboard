import test from "node:test";
import assert from "node:assert/strict";
import { incompleteEntryAlert, opsPulseStatusForDriver } from "./cod-eod-incomplete.ts";

const t0 = Date.parse("2026-12-08T12:00:00+05:30");

test("OpsPulse Completed only when cash-sheet status is Completed", () => {
  assert.equal(opsPulseStatusForDriver("DA1", [{ providerEmployeeId: "DA1", reconciliationStatus: "Completed" }], 100), "Completed");
  assert.equal(opsPulseStatusForDriver("DA1", [{ providerEmployeeId: "DA1", reconciliationStatus: "Pending" }], 100), "Pending");
  assert.equal(opsPulseStatusForDriver("DA1", [{ providerEmployeeId: "DA1", reconciliationStatus: "Mismatch" }], 100), "Other");
  assert.equal(opsPulseStatusForDriver("DA1", [], 100), "Missing");
  assert.equal(opsPulseStatusForDriver("da1", [{ providerEmployeeId: "DA1", reconciliationStatus: "Completed" }], 100), "Completed");
});

test("incomplete alert waits for route close, 1h grace, then two-hour throttle", () => {
  assert.equal(incompleteEntryAlert({ expectedAmount: 0, opsPulseStatus: "Missing", routeCompletedAt: t0, nowMs: t0 + 2 * 3600000, lastAlertAt: null }).due, false);
  assert.equal(incompleteEntryAlert({ expectedAmount: 250.555, opsPulseStatus: "Completed", routeCompletedAt: t0, nowMs: t0 + 2 * 3600000, lastAlertAt: null }).due, false);
  assert.equal(incompleteEntryAlert({ expectedAmount: 250, opsPulseStatus: "Missing", routeCompletedAt: null, nowMs: t0 + 2 * 3600000, lastAlertAt: null }).due, false);
  assert.equal(incompleteEntryAlert({ expectedAmount: 250, opsPulseStatus: "Pending", routeCompletedAt: t0, nowMs: t0 + 30 * 60000, lastAlertAt: null }).due, false);
  assert.equal(incompleteEntryAlert({ expectedAmount: 250, opsPulseStatus: "Missing", routeCompletedAt: t0, nowMs: t0 + 60 * 60000, lastAlertAt: null }).due, true);
  assert.equal(incompleteEntryAlert({ expectedAmount: 250, opsPulseStatus: "Missing", routeCompletedAt: t0, nowMs: t0 + 70 * 60000, lastAlertAt: t0 + 65 * 60000 }).due, false);
  assert.equal(incompleteEntryAlert({ expectedAmount: 250, opsPulseStatus: "Missing", routeCompletedAt: t0, nowMs: t0 + 80 * 60000, lastAlertAt: t0 + 65 * 60000 }).due, false);
  const pending = { expectedAmount: 250, opsPulseStatus: "Missing", routeCompletedAt: t0, nowMs: t0 + 185 * 60000, lastAlertAt: t0 + 65 * 60000 };
  assert.equal(incompleteEntryAlert({ ...pending, alertCount: 1 }).due, true);
  assert.equal(incompleteEntryAlert({ ...pending, alertCount: 2 }).due, false);
});
