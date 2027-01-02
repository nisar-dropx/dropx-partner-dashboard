import assert from "node:assert/strict";
import test from "node:test";
import { workedIdInitialMonth } from "./worked-id-initial-month.ts";

test("review opens on the month of the previous IST day, including year and leap-day transitions", () => {
  assert.equal(workedIdInitialMonth(undefined, true, "2027-01-01"), "2026-12");
  assert.equal(workedIdInitialMonth(undefined, true, "2027-01-02"), "2027-01");
  assert.equal(workedIdInitialMonth(undefined, true, "2028-03-01"), "2028-02");
  assert.equal(workedIdInitialMonth("2027-13", true, "2027-02-01"), "2027-01");
});

test("daily usage still opens on the current IST month and valid links override both defaults", () => {
  assert.equal(workedIdInitialMonth(undefined, false, "2027-01-01"), "2027-01");
  assert.equal(workedIdInitialMonth("2027-01", true, "2027-01-01"), "2027-01");
  assert.equal(workedIdInitialMonth("2026-08", true, "2027-01-01"), "2026-08");
  assert.equal(workedIdInitialMonth("2026-08", false, "2027-01-01"), "2026-08");
});
