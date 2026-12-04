import assert from "node:assert/strict";
import test from "node:test";
import { computePPI, fetchChunked, invTimestampMs, istHourOf } from "./ppi-calc.mjs";

const ist = (iso) => Date.parse(`${iso}+05:30`);

test("invTimestampMs parses epoch ms, numeric strings, ISO strings, and IST space-separated strings", () => {
  const expected = ist("2026-12-04T06:02:10");
  assert.equal(invTimestampMs({ eventTimestampMs: expected }), expected);
  assert.equal(invTimestampMs({ timestamp: String(expected) }), expected);
  assert.equal(invTimestampMs({ Timestamp: "2026-12-04 06:02:10" }), expected);
  assert.equal(invTimestampMs({ timestamp: "2026-12-04T06:02:10+05:30" }), expected);
  assert.equal(invTimestampMs({}), 0);
});

test("istHourOf converts epoch ms to IST hour 0..23", () => {
  assert.equal(istHourOf(ist("2026-12-04T00:15:00")), 0);
  assert.equal(istHourOf(ist("2026-12-04T06:00:00")), 6);
  assert.equal(istHourOf(ist("2026-12-04T23:59:59")), 23);
});

test("fetchChunked splits a day into disjoint slices and subdivides any slice near the API row cap", async () => {
  const fromMs = ist("2026-12-04T00:00:00");
  const toMs = ist("2026-12-04T08:59:59.999");
  const seen = [];
  const rows = await fetchChunked(
    async (start, end) => {
      seen.push([start, end]);
      // Simulate slice 2 (03:00–06:00) hitting the cap when full-width, but not when split in half.
      const span = end - start + 1;
      if (start >= ist("2026-12-04T03:00:00") && start < ist("2026-12-04T06:00:00") && span > 2 * 3600 * 1000) {
        return Array.from({ length: 10 }, (_, i) => ({ id: `capped-${i}` }));
      }
      return [{ start, end }];
    },
    fromMs,
    toMs,
    { chunkMs: 3 * 3600 * 1000, splitThreshold: 10, minChunkMs: 60 * 60 * 1000 },
  );

  // Slices: [00-03), [03-06) -> split into [03-04:30) and [04:30-06), then [06-09)
  assert.equal(seen.length, 5);
  assert.equal(rows.length, 4); // the capped parent result is replaced by its two halves
  // All kept ranges are strictly disjoint and cover [fromMs, toMs] without gaps
  assert.equal(rows[0].start, fromMs);
  for (let i = 1; i < rows.length; i++) {
    assert.equal(rows[i].start, rows[i - 1].end + 1);
  }
  assert.equal(rows.at(-1).end, toMs);
});

test("computePPI counts all InventoryAudit picks per picker and per IST hour (not just picks inside order windows)", () => {
  const t0 = ist("2026-12-04T08:00:00");
  const t1 = ist("2026-12-04T08:02:00"); // 120s order
  const auditRows = [
    // Deliberately reversed order (COMPLETE_PACKAGE before OFFERED) + multiple OFFERED rows
    { procurementListId: "ord-1", username: "alice", process: "COMPLETE_PACKAGE", startTimestamp: t1, endTimestamp: t1 },
    { procurementListId: "ord-1", username: "bob", process: "OFFERED", startTimestamp: t0 + 10_000, endTimestamp: t0 + 10_000 },
    { procurementListId: "ord-1", username: "alice", process: "OFFERED", startTimestamp: t0, endTimestamp: t0 },
  ];
  const invRows = [
    // Inside order window: 3 units
    { user: "alice", eventTimestampMs: t0 + 30_000, deltaQuantity: -3 },
    // Outside order window (e.g. pick from an unmatched or pre-scanned order): 5 units — MUST still count!
    { user: "alice", eventTimestampMs: t1 + 60_000, deltaQuantity: -5 },
    // Different user with 0 completed orders: should count in hourly total, not create a 0-order picker row
    { user: "charlie", eventTimestampMs: t0 + 45_000, deltaQuantity: -2 },
  ];

  const { orderResults, byUser, byHour } = computePPI(auditRows, invRows);
  assert.equal(orderResults.length, 1);
  assert.equal(orderResults[0].ppt_seconds, 120);
  assert.equal(orderResults[0].unit_count, 3); // per-order detail stays window-matched

  // Per-picker total units = 3 + 5 = 8 (matches PPI Calculation Dashboard)
  assert.equal(byUser.size, 1);
  assert.deepEqual(byUser.get("alice"), { orders: 1, units: 8, totalPptMs: 120_000 });

  // Per-hour total units = 3 + 5 + 2 = 10 (matches PPI Calculation Dashboard)
  assert.deepEqual(byHour.get(8), { orders: 1, units: 10, totalPptMs: 120_000 });
});
