import test from "node:test";
import assert from "node:assert/strict";
import {
  clampAggregateWorkDaysQuantity,
  inclusiveDateCount,
  maxWorkDaysWithPaidExclusions,
  paidExclusionDatesInRange,
  validateAttendanceImportPaidExclusionCapacity
} from "./workforce-attendance-adhoc-capacity.ts";
import { indexPaidWorkforceExclusionDayKeys } from "./workforce-paid-exclusion-days.ts";

test("inclusive November 2026 has 30 days", () => {
  assert.equal(inclusiveDateCount("2026-11-01", "2026-11-30"), 30);
});

test("max work days reserves paid ad hoc exclusions", () => {
  assert.equal(maxWorkDaysWithPaidExclusions(30, 0), 30);
  assert.equal(maxWorkDaysWithPaidExclusions(30, 2), 28);
  assert.equal(maxWorkDaysWithPaidExclusions(30, 30), 0);
  assert.equal(maxWorkDaysWithPaidExclusions(30, 40), 0);
});

test("clampAggregateWorkDaysQuantity prevents overflow without inventing days", () => {
  assert.equal(clampAggregateWorkDaysQuantity(30, 30, 2), 28);
  assert.equal(clampAggregateWorkDaysQuantity(27, 30, 2), 27);
  assert.equal(clampAggregateWorkDaysQuantity(0, 30, 2), 0);
});

test("import validation rejects WORK_DAYS that collide with paid exclusions", () => {
  const keys = new Set([
    "worker|station|2026-11-02",
    "worker|station|2026-11-11"
  ]);
  const issues = validateAttendanceImportPaidExclusionCapacity([{
    rowNumber: 4,
    dropxId: "DF1",
    action: "REPLACE",
    inputType: "ATTENDANCE",
    fieldCode: "WORK_DAYS",
    attendanceBasis: "days",
    workDays: 30,
    workforceId: "worker",
    locationId: "station",
    effectiveFrom: "2026-11-01",
    effectiveTo: "2026-11-30"
  }], keys);
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /cannot exceed 28 days/i);
  assert.match(issues[0].message, /2 paid ad hoc days/i);
});

test("import validation allows WORK_DAYS within remaining capacity", () => {
  const keys = new Set(["worker|station|2026-11-03"]);
  assert.deepEqual(validateAttendanceImportPaidExclusionCapacity([{
    rowNumber: 2,
    dropxId: "DF1",
    action: "REPLACE",
    inputType: "ATTENDANCE",
    attendanceBasis: "days",
    workDays: 29,
    workforceId: "worker",
    locationId: "station",
    effectiveFrom: "2026-11-01",
    effectiveTo: "2026-11-30"
  }], keys), []);
});

test("paidExclusionDatesInRange only counts dates inside the attendance window", () => {
  const keys = new Set([
    "worker|station|2026-10-31",
    "worker|station|2026-11-01",
    "worker|station|2026-12-01"
  ]);
  assert.deepEqual(
    paidExclusionDatesInRange(keys, "worker", "station", "2026-11-01", "2026-11-30"),
    ["2026-11-01"]
  );
});

test("indexPaidWorkforceExclusionDayKeys includes delivery payout stations", () => {
  const keys = indexPaidWorkforceExclusionDayKeys([{
    location_id: "gdrd",
    status: "processed",
    request_no: "REQ1",
    adhoc_client: "Amazon",
    delivery_identity_confirmed: true,
    delivery_provider_employee_id: "2001",
    delivery_work_date: "2026-11-09",
    delivery_performer_workforce_id: "worker",
    delivery_performer_mode: "van_driver",
    adhoc_payout_effect: "full_day",
    delivery_payout_station_ids: ["gdrd", "xaph"]
  }], []);
  assert.equal(keys.has("worker|gdrd|2026-11-09"), true);
  assert.equal(keys.has("worker|xaph|2026-11-09"), true);
});

test("indexPaidWorkforceExclusionDayKeys ignores base-only ad hoc days", () => {
  const keys = indexPaidWorkforceExclusionDayKeys([{
    location_id: "gdrd",
    status: "processed",
    request_no: "REQ2",
    adhoc_client: "Amazon",
    delivery_identity_confirmed: true,
    delivery_provider_employee_id: "2001",
    delivery_work_date: "2026-11-10",
    delivery_performer_workforce_id: "worker",
    delivery_performer_mode: "existing_odcd",
    adhoc_payout_effect: "base_only",
    delivery_payout_station_ids: ["gdrd"]
  }], []);
  assert.equal(keys.size, 0);
});
