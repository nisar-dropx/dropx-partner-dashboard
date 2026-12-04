import assert from "node:assert/strict";
import test from "node:test";
import { toPortalPayload } from "./portal.mjs";

test("portal payload keeps shipment lines and drops them when this run did not load shipments", () => {
  const withLines = toPortalPayload(
    {
      store: "TTG9",
      istDate: "2026-12-04",
      shipments: [
        { refId: "b", fc: "HCI2", receivedDate: "2026-12-04", receivedOn: "2026-12-04 09:00:00", received: 10, stow: 10, pending: 0, receivedAtMs: 1 },
        { refId: "a", fc: "HHY7", receivedDate: "2026-12-04", receivedOn: "2026-12-04 08:00:00", received: 40, stow: 10, pending: 30, dmg: 0, short: 0, status: "recon_pending", needsReason: false, reconPct: 25 },
      ],
    },
    "2026-12-04T04:00:00.000Z",
  );
  assert.equal(withLines.storeCode, "TTG9");
  assert.equal(withLines.data.stowByDate["2026-12-04"].pending, 30);
  assert.equal(withLines.data.shipmentRows[0].refId, "a");
  assert.equal(withLines.data.shipmentRows[0].pending, 30);
  assert.equal(withLines.data.shipmentRows[0].receivedAtMs, undefined);
  assert.equal(JSON.stringify(withLines).includes("receivedAtMs"), false);

  const iolOnly = toPortalPayload({ store: "TTG9", iol: { rows: [] } }, "2026-12-04T05:00:00.000Z");
  assert.equal(Object.hasOwn(iolOnly.data, "shipmentRows"), false);
  assert.deepEqual(iolOnly.data.stowByDate, {});
});
