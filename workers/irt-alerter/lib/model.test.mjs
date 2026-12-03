import test from "node:test";
import assert from "node:assert/strict";
import {
  STATUS,
  addDays,
  classifyShipment,
  istDate,
  istMinuteOfDay,
  parseIstTimestamp,
  pendingUnits,
  reconPct,
  summarizeShipments,
} from "./model.mjs";
import { normalizeExpiryMs, normalizeLastAccessedMs } from "./firefox-cookies.mjs";

const base = {
  ref_id: "HCI2_TCD4_x",
  received_units: 100,
  stow: 100,
  dmg: 0,
  short: 0,
  tsr: 0,
  recon_done: true,
  recon_assumed: false,
  is_overdue: false,
  dmg_pending_hv: 0,
  short_pending_hv: 0,
};

test("istDate / istMinuteOfDay use IST, not UTC", () => {
  const t = Date.parse("2026-12-02T20:00:00Z"); // 01:30 IST on 12-03
  assert.equal(istDate(t), "2026-12-03");
  assert.equal(istMinuteOfDay(t), 90);
  assert.equal(addDays("2026-12-01", 1), "2026-12-02");
  assert.equal(addDays("2026-12-01", -1), "2026-11-30");
});

test("IRT timestamps are IST wall-clock", () => {
  const ms = parseIstTimestamp("2026-12-02 04:10:58.121");
  assert.equal(new Date(ms).toISOString(), "2026-12-01T22:40:58.121Z");
  assert.equal(parseIstTimestamp("garbage"), null);
  assert.equal(parseIstTimestamp(null), null);
});

test("pending units = received - stow - dmg - short - tsr (matches iog_in_progress in the HAR)", () => {
  assert.equal(pendingUnits({ received_units: 797, stow: 705, dmg: 4, short: 0, tsr: 0 }), 88);
  assert.equal(pendingUnits({ received_units: 352, stow: 329, dmg: 6, short: 17, tsr: 0 }), 0);
  assert.equal(pendingUnits({ received_units: 3200, stow: 3144, dmg: 29, short: 29, tsr: 0 }), 0); // never negative
});

test("recon pct matches the page", () => {
  assert.equal(reconPct({ received_units: 797, stow: 705, dmg: 4, tsr: 0 }), 89); // 709/797 = 88.96%
  assert.equal(reconPct({ received_units: 352, stow: 329, dmg: 6, tsr: 0 }), 95.2);
  assert.equal(reconPct({ received_units: 0 }), 100);
});

test("status rules mirror the IRT page", () => {
  const ctx = { threshold: 99, records: {} };
  assert.equal(classifyShipment({ ...base, recon_done: false }, ctx).status, STATUS.RECON_PENDING);
  assert.equal(classifyShipment({ ...base, recon_done: false, is_overdue: true }, ctx).status, STATUS.STALE);
  assert.equal(classifyShipment({ ...base, recon_assumed: true }, ctx).status, STATUS.RECONCILED_SHORTAGE);
  assert.equal(classifyShipment({ ...base, dmg_pending_hv: 1 }, ctx).status, STATUS.NEED_ACK);
  assert.equal(classifyShipment(base, ctx).status, STATUS.CLEAN);
  // 90% recon, no ticket -> needs a reason; with a ticket record -> clean
  const low = { ...base, stow: 90 };
  assert.equal(classifyShipment(low, ctx).status, STATUS.RECON_REASON);
  assert.equal(classifyShipment(low, { threshold: 99, records: { [base.ref_id]: { reason: "x" } } }).status, STATUS.CLEAN);
});

test("needsReason is independent of status (as the page's 'need recon reason' pill)", () => {
  const ctx = { threshold: 99, records: {} };
  const pendingLow = classifyShipment({ ...base, recon_done: false, stow: 80 }, ctx);
  assert.equal(pendingLow.status, STATUS.RECON_PENDING);
  assert.equal(pendingLow.needsReason, true);
});

test("HAR TCD4 snapshot reproduces the page pills: 5 need reason / 3 reconciled (shortage) / 2 pending", () => {
  const rows = [
    { ref_id: "a", received_units: 797, stow: 705, dmg: 4, short: 0, recon_done: false },
    { ref_id: "b", received_units: 352, stow: 329, dmg: 6, short: 17, recon_done: true, recon_assumed: true },
    { ref_id: "c", received_units: 206, stow: 202, dmg: 0, short: 4, recon_done: true, recon_assumed: true },
    { ref_id: "d", received_units: 235, stow: 162, dmg: 3, short: 0, recon_done: false },
    { ref_id: "e", received_units: 973, stow: 956, dmg: 1, short: 16, recon_done: true, recon_assumed: true },
  ].map((r) => ({ tsr: 0, ...r }));
  const ctx = { threshold: 99, records: {} };
  const sum = summarizeShipments(rows.map((r) => ({ ...classifyShipment(r, ctx) })));
  assert.equal(sum.total, 5);
  assert.equal(sum.needReason, 5);
  assert.equal(sum.reconciledShortage, 3);
  assert.equal(sum.reconPending, 2);
  assert.equal(sum.stale, 0);
});

test("Firefox cookie timestamps normalise", () => {
  assert.equal(normalizeExpiryMs(1796505208), 1796505208000); // seconds
  assert.equal(normalizeExpiryMs(1796505208000), 1796505208000); // ms
  assert.equal(normalizeExpiryMs(0), null);
  assert.equal(normalizeLastAccessedMs(1764720000000000), 1764720000000); // micros
});
