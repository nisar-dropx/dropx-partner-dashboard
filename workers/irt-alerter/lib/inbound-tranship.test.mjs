import test from "node:test";
import assert from "node:assert/strict";
import {
  attachInboundStatus,
  isInboundStowComplete,
  isShipmentDetailReconciled,
  refMatchKey,
  shouldSkipStowForReconcile,
} from "./inbound-tranship.mjs";
import { dueStowAlerts } from "./sla.mjs";
import { IST, shipment } from "./fixtures.mjs";

test("refMatchKey aligns short card refs with full UUID inbound ids", () => {
  assert.equal(refMatchKey("HCI2_TCD4_1459de9e-b2d4-49d0-a15b-b3c60d0ab58c"), "hci2_tcd4_1459de9e");
  assert.equal(refMatchKey("HCI2_TCD4_1459de9e"), "hci2_tcd4_1459de9e");
  assert.equal(
    refMatchKey("HCI2_TCD4_1459de9e"),
    refMatchKey("HCI2_TCD4_1459de9e-b2d4-49d0-a15b-b3c60d0ab58c"),
  );
});

test("HAR case: ARCHIVED + 100% complete is inbound-stow-complete", () => {
  const manifest = {
    amazonShipmentRefId: "HCI2_TCD4_1459de9e-b2d4-49d0-a15b-b3c60d0ab58c",
    percentageCompletion: 100,
    transshipStatus: "ARCHIVED",
    totalUnits: 1166,
  };
  assert.equal(isInboundStowComplete(manifest), true);
  assert.equal(isInboundStowComplete({ transshipStatus: "RECEIVED", percentageCompletion: 40 }), false);
  assert.equal(isInboundStowComplete({ percentageCompletion: 100 }), true);
});

test("SHIPMENT_CLOSED / reconcileTime from getShipmentForShipmentId means reconciled", () => {
  assert.equal(
    isShipmentDetailReconciled({
      shipmentStatus: "SHIPMENT_CLOSED",
      reconcileTime: 1.796614476301e9,
      totalUnits: 1166,
    }),
    true,
  );
  assert.equal(isShipmentDetailReconciled({ shipmentStatus: "IN_PROGRESS" }), false);
});

test("attachInboundStatus stamps the TCD4 false-positive shipment so stow alerts skip it", () => {
  const rows = [
    shipment({
      refId: "HCI2_TCD4_1459de9e-b2d4-49d0-a15b-b3c60d0ab58c",
      received: 1166,
      stow: 857,
      pending: 308,
      receivedOn: "2026-12-07T02:30:00",
    }),
    shipment({
      refId: "HCI2_TCD4_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      received: 800,
      stow: 100,
      pending: 700,
      receivedOn: "2026-12-07T02:30:00",
    }),
  ];
  attachInboundStatus(rows, [
    {
      amazonShipmentRefId: "HCI2_TCD4_1459de9e-b2d4-49d0-a15b-b3c60d0ab58c",
      percentageCompletion: 100,
      transshipStatus: "ARCHIVED",
      totalUnits: 1166,
    },
  ]);
  assert.equal(rows[0].inboundStowComplete, true);
  assert.equal(rows[0].inboundStatus, "ARCHIVED");
  assert.equal(rows[1].inboundStowComplete, false);
  assert.equal(shouldSkipStowForReconcile(rows[0]), true);
  assert.equal(shouldSkipStowForReconcile(rows[1]), false);

  const now = IST("2026-12-07T09:50:00");
  const due = dueStowAlerts(rows, now);
  assert.equal(due.length, 1);
  assert.equal(due[0].shipment.refId, rows[1].refId);
});

test("IRT reconDone alone also suppresses stow pendency", () => {
  const sh = shipment({
    refId: "HCI2_TCD4_recon0001",
    received: 1000,
    stow: 700,
    pending: 300,
    receivedOn: "2026-12-07T02:30:00",
    reconDone: true,
  });
  assert.equal(shouldSkipStowForReconcile(sh), true);
  assert.equal(dueStowAlerts([sh], IST("2026-12-07T09:50:00")).length, 0);
});
