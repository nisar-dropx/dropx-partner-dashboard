import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mergeIrtSnapshot,
  snapshotAgeMinutes,
  stowTone,
  summarizeIrtStore,
  validateIrtPayload
} from "./irt-snapshot-core.ts";

const counts = (o = {}) => ({ total: 10, clean: 6, needReason: 1, reconciledShortage: 1, needAck: 0, reconPending: 2, stale: 0, ...o });

test("payload validation accepts a worker payload and rejects bad ones", () => {
  const ok = validateIrtPayload({ scrapedAt: "2026-12-03T01:00:00Z", stores: [{ storeCode: "tcd4", data: { store: "TCD4" } }] });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.stores[0].storeCode, "TCD4");
  assert.equal(validateIrtPayload(null).ok, false);
  assert.equal(validateIrtPayload({ scrapedAt: "nope", stores: [{ storeCode: "TCD4", data: {} }] }).ok, false);
  assert.equal(validateIrtPayload({ scrapedAt: "2026-12-03T01:00:00Z", stores: [] }).ok, false);
  assert.equal(validateIrtPayload({ scrapedAt: "2026-12-03T01:00:00Z", stores: [{ storeCode: "TC D4", data: {} }] }).ok, false);
  assert.equal(validateIrtPayload({ scrapedAt: "2026-12-03T01:00:00Z", stores: [{ storeCode: "TCD4" }] }).ok, false);
});

test("merge: parts not fetched keep their old value and errors are scoped per part", () => {
  const old = {
    istDate: "2026-12-03",
    alerts: { pendingAcks: { total: 4 } },
    iol: { rows: [] },
    shipmentCounts: { "2026-12-02": counts() },
    errors: { iol: "timeout", alerts: "boom" },
    partsUpdatedAt: { alerts: "t0", iol: "t0" }
  };
  const incoming = {
    istDate: "2026-12-03",
    parts: ["shipments"],
    shipmentCounts: { "2026-12-03": counts({ total: 3 }) },
    stowByDate: { "2026-12-03": { shipments: 3, received: 100, stow: 90, pending: 10 } },
    errors: { shipments: "partial" }
  };
  const m = mergeIrtSnapshot(old, incoming, "t1");
  assert.equal(m.alerts.pendingAcks.total, 4); // kept
  assert.deepEqual(Object.keys(m.shipmentCounts).sort(), ["2026-12-02", "2026-12-03"]);
  assert.deepEqual(m.errors, { iol: "timeout", alerts: "boom", shipments: "partial" });
  assert.deepEqual(m.partsUpdatedAt, { alerts: "t0", iol: "t0", shipments: "t1" });
});

test("merge: a refetched part clears its old error and old dates are pruned", () => {
  const old = { istDate: "2026-12-03", shipmentCounts: { "2026-11-20": counts() }, errors: { iol: "timeout" } };
  const m = mergeIrtSnapshot(old, { istDate: "2026-12-03", parts: ["iol"], iol: { rows: [] }, errors: {} }, "t1");
  assert.deepEqual(m.errors, {});
  assert.deepEqual(m.shipmentCounts, {});
});

test("merge keeps shipment lines for dates this run did not load", () => {
  const old = {
    istDate: "2026-12-04",
    shipmentRows: [
      { refId: "y", receivedDate: "2026-12-03", pending: 4 },
      { refId: "t", receivedDate: "2026-12-04", pending: 9 }
    ]
  };
  const todayOnly = mergeIrtSnapshot(old, {
    istDate: "2026-12-04",
    parts: ["shipments"],
    stowByDate: { "2026-12-04": { shipments: 1, received: 10, stow: 1, pending: 9 } },
    shipmentRows: [{ refId: "t2", receivedDate: "2026-12-04", pending: 9 }]
  }, "t1");
  assert.deepEqual(todayOnly.shipmentRows.map((r) => r.refId).sort(), ["t2", "y"]);

  const untouched = mergeIrtSnapshot(old, { istDate: "2026-12-04", parts: ["iol"], iol: { rows: [] } }, "t2");
  assert.deepEqual(untouched.shipmentRows.map((r) => r.refId), ["y", "t"]);
});

test("merge drops shipment lines that aged out of the retention window and never drops new lines", () => {
  const old = {
    istDate: "2026-12-04",
    shipmentRows: [
      { refId: "ancient", receivedDate: "2026-11-01", pending: 1 },
      { refId: "edge", receivedDate: "2026-11-30", pending: 1 },
      { refId: "undated", receivedDate: null, pending: 1 },
    ]
  };
  const m = mergeIrtSnapshot(old, {
    istDate: "2026-12-04",
    parts: ["shipments"],
    stowByDate: { "2026-12-04": { shipments: 1, received: 10, stow: 1, pending: 9 } },
    shipmentRows: [{ refId: "new", receivedDate: "2026-12-04", pending: 9 }]
  }, "t1");
  // Floor for 2026-12-04 with KEEP_DAYS = 4 is 2026-11-30: that day stays, 2026-11-01 and undated lines go.
  assert.deepEqual(m.shipmentRows.map((r) => r.refId), ["new", "edge"]);

  const capped = Array.from({ length: 450 }, (_, i) => ({ refId: `old${i}`, receivedDate: "2026-12-03", pending: 1 }));
  const big = mergeIrtSnapshot({ istDate: "2026-12-04", shipmentRows: capped }, {
    istDate: "2026-12-04",
    parts: ["shipments"],
    shipmentRows: [{ refId: "fresh", receivedDate: "2026-12-04", pending: 1 }]
  }, "t1");
  assert.equal(big.shipmentRows.length, 400);
  assert.equal(big.shipmentRows[0].refId, "fresh");
});

test("merge into nothing stores the incoming snapshot", () => {
  const m = mergeIrtSnapshot(null, { istDate: "2026-12-03", parts: ["alerts"], alerts: { pendingAcks: { total: 0 } } }, "t1");
  assert.equal(m.alerts.pendingAcks.total, 0);
  assert.deepEqual(m.partsUpdatedAt, { alerts: "t1" });
});

test("summary: ACKs, stow %, IOL over 7 days and recon issues", () => {
  const data = {
    istDate: "2026-12-03",
    yesterday: "2026-12-02",
    alerts: { pendingAcks: { total: 7 } },
    stowByDate: { "2026-12-03": { shipments: 4, received: 1000, stow: 970, pending: 30 } },
    iol: { rows: [{ name: "Grand Total", cells: { "2-7 days": 50, "7-14 days": 5, "> 14 days": 9 } }] },
    shipmentCounts: { "2026-12-02": counts({ needReason: 2, reconciledShortage: 1, needAck: 1, stale: 1, reconPending: 3 }) }
  };
  const s = summarizeIrtStore(data);
  assert.equal(s.pendingAcks, 7);
  assert.equal(s.stowPct, 97);
  assert.equal(s.stowTone, "warn");
  assert.equal(s.iolOver7, 14);
  assert.equal(s.iolOver14, 9);
  assert.equal(s.reconIssues, 5);
  assert.equal(s.reconPending, 3);
});

test("summary falls back to the store summary row and handles empty data", () => {
  const s = summarizeIrtStore({ istDate: "2026-12-03", summary: [{ date: "2026-12-03", received: 200, stow: 100 }] });
  assert.equal(s.stowPct, 50);
  assert.equal(s.stowTone, "bad");
  assert.equal(s.pendingAcks, null);
  assert.equal(s.iolOver7, null);
  assert.equal(s.reconIssues, null);
  const empty = summarizeIrtStore(null);
  assert.equal(empty.stowPct, null);
  assert.equal(empty.stowTone, "muted");
});

test("stow tone thresholds: >98 good, >95 warn, else bad", () => {
  assert.equal(stowTone(98.5), "good");
  assert.equal(stowTone(98), "warn");
  assert.equal(stowTone(95), "bad");
  assert.equal(stowTone(null), "muted");
});

test("snapshot age in minutes", () => {
  const now = Date.parse("2026-12-03T10:00:00Z");
  assert.equal(snapshotAgeMinutes("2026-12-03T09:30:00Z", now), 30);
  assert.equal(snapshotAgeMinutes(null, now), null);
  assert.equal(snapshotAgeMinutes("garbage", now), null);
});
