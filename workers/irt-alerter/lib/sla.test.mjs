import test from "node:test";
import assert from "node:assert/strict";
import { categorize, dueStowAlerts, evaluateShipment, slaMinutes } from "./sla.mjs";
import { IST, shipment } from "./fixtures.mjs";

test("HCI3* is frozen, everything else dry", () => {
  assert.equal(categorize("HCI3"), "frozen");
  assert.equal(categorize("HCI3_TCD4"), "frozen");
  assert.equal(categorize("HCI2"), "dry");
  assert.equal(categorize("HHY1"), "dry");
  assert.equal(categorize(undefined), "dry");
});

test("SLA minutes: frozen 60, dry 240 up to 1500 units then +60 per 650 pro-rata", () => {
  assert.equal(slaMinutes("frozen", 5000), 60);
  assert.equal(slaMinutes("dry", 800), 240);
  assert.equal(slaMinutes("dry", 1500), 240);
  assert.equal(slaMinutes("dry", 2150), 300);
  assert.equal(Math.round(slaMinutes("dry", 1825)), 270);
});

test("evaluateShipment: ok / risk / breached around the SLA time", () => {
  const sh = shipment({ received: 800, receivedOn: "2026-12-03T04:00:00", stow: 700 });
  assert.equal(evaluateShipment(sh, IST("2026-12-03T07:00:00")).status, "ok");
  assert.equal(evaluateShipment(sh, IST("2026-12-03T07:50:00")).status, "risk");
  assert.equal(evaluateShipment(sh, IST("2026-12-03T08:00:00")).status, "breached");
  assert.equal(evaluateShipment(sh, IST("2026-12-03T08:00:00")).elapsedMin, 240);
});

test("dueStowAlerts: only breached with pending units, not already alerted, frozen first", () => {
  const now = IST("2026-12-03T10:00:00");
  const dry = shipment({ refId: "dry1", received: 800, stow: 700, receivedOn: "2026-12-03T04:00:00" });
  const frozen = shipment({ refId: "fro1", fc: "HCI3", received: 200, stow: 100, receivedOn: "2026-12-03T08:30:00" });
  const done = shipment({ refId: "done1", received: 800, stow: 800, receivedOn: "2026-12-03T04:00:00" });
  const young = shipment({ refId: "young", received: 800, stow: 700, receivedOn: "2026-12-03T09:00:00" });
  const due = dueStowAlerts([dry, frozen, done, young], now);
  assert.deepEqual(due.map((d) => d.shipment.refId), ["fro1", "dry1"]);
  const again = dueStowAlerts([dry, frozen], now, { alreadyAlerted: new Set(["fro1"]) });
  assert.deepEqual(again.map((d) => d.shipment.refId), ["dry1"]);
  assert.equal(dueStowAlerts([dry], now, { minPending: 200 }).length, 0);
});
