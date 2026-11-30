import test from "node:test";
import assert from "node:assert/strict";
import {
  stockSummary,
  stockChanges,
  validScannerBurst,
  validateStockCapture,
} from "./physical-audit-policy.ts";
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
