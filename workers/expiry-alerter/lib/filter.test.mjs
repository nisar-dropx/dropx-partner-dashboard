import assert from "node:assert/strict";
import test from "node:test";
import { displayBin } from "./cards.mjs";
import { overdueExpiryRows, pageRows } from "./filter.mjs";

const asOf = Date.parse("2027-01-02T08:00:00+05:30");

test("keeps today shrink and past expiration, drops future and N/A dates", () => {
  const rows = overdueExpiryRows([
    {
      locationId: "Bin:AMB-D02A2",
      productTitle: "\"Modern Bread\"",
      expirationQuantityMap: { "2027-01-03 23:59:59": 2 },
      shrinkDateMap: { "2027-01-02 23:59:59": 2 },
      newTotalQuantity: 2,
      unit: "unit",
      asin: "B08FN9MZ52",
      fcsku: "B08FN9MZ52",
      ageInDays: 3,
    },
    {
      locationId: "Bin:AMB-A05A1",
      productTitle: "Vega Brush",
      expirationQuantityMap: { "0001-01-01 23:59:59": 1 },
      shrinkDateMap: {},
      newTotalQuantity: 1,
      asin: "B00ARRJXJ0",
    },
    {
      locationId: "Bin:P-4-F400A100",
      productTitle: "Tez Test Pharma Diaper",
      expirationQuantityMap: { "2026-12-12 23:59:59": 1 },
      shrinkDateMap: { "2026-10-28 18:29:59": 1 },
      newTotalQuantity: 1,
      asin: "B0DF2RWJBR",
      fcsku: "B0DF2RWJBR",
      ageInDays: 100,
    },
    {
      locationId: "Bin:AMB-Z9",
      productTitle: "Future item",
      expirationQuantityMap: { "2027-08-25 23:59:59": 4 },
      shrinkDateMap: { "2027-07-11 18:29:59": 4 },
      newTotalQuantity: 4,
    },
    {
      locationId: "FOH:FRONT",
      productTitle: "Front of house",
      expirationQuantityMap: { "2026-12-01 23:59:59": 1 },
      newTotalQuantity: 1,
    },
  ], asOf);

  assert.equal(rows.length, 2);
  assert.equal(rows[0].bin, "AMB-D02A2");
  assert.equal(rows[0].product, "Modern Bread");
  assert.equal(rows[1].asin, "B0DF2RWJBR");
});

test("wraps long TransferTote bin names so they stay inside the Bin column", () => {
  assert.equal(displayBin("TransferTote:tsxT11094"), "TransferTote:\ntsxT11094");
  assert.equal(displayBin("Bin:AMB-D02A2"), "AMB-D02A2");
});

test("pages ten dashboard rows at a time", () => {
  const rows = Array.from({ length: 23 }, (_, i) => ({ bin: String(i) }));
  const pages = pageRows(rows, 10);
  assert.equal(pages.length, 3);
  assert.equal(pages[2].length, 3);
});
