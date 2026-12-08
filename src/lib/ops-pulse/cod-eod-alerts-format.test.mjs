import test from "node:test";
import assert from "node:assert/strict";
import {
  formatEodCertificateAlert,
  formatIncompleteEntryAlert,
  formatMissingSccAlert,
  formatRtsPendingAlert,
  resolveEodAlertTarget,
} from "./cod-eod-alerts-format.ts";
import { COD_EOD_TESTING_GROUP_JID } from "./cod-eod-core.ts";

test("alert formatters use captions plus table payloads, not ASCII tables", () => {
  const incomplete = formatIncompleteEntryAlert({
    stationCode: "TIRC",
    businessDate: "2026-12-08",
    rows: [{ driverId: "1", driverName: "Asha", expectedAmount: 100.5, opsPulseStatus: "Missing", routeCompletedAt: Date.parse("2026-12-08T18:00:00+05:30") }],
  });
  assert.match(incomplete.caption, /TIRC/);
  assert.match(incomplete.caption, /OpsPulse/);
  assert.equal(incomplete.caption.includes("```"), false);
  assert.deepEqual(incomplete.table.columns, ["DA ID", "DA name", "Expected", "OpsPulse", "Route closed"]);
  assert.equal(incomplete.table.rows.length, 1);
  assert.equal(incomplete.table.rows[0][0], "1");

  const missing = formatMissingSccAlert({
    stationCode: "TIRC",
    businessDate: "2026-12-08",
    rows: [{ driverId: "9", driverName: "Ravi", amount: 55 }],
    mentionToken: "@919999999999",
  });
  assert.match(missing.caption, /SCC roster miss/);
  assert.match(missing.caption, /@919999999999/);
  assert.equal(missing.table.rows[0][2], "₹55.00");

  const rts = formatRtsPendingAlert({ stationCode: "TIRC", businessDate: "2026-12-08", pendingCount: 3, pendingValue: 450 });
  assert.match(rts.caption, /RTS pendency/);
  assert.equal(rts.table.rows[0][1], 3);

  const cert = formatEodCertificateAlert({
    stationCode: "TIRC",
    businessDate: "2026-12-08",
    dueTime: "21:00",
    summary: {
      expectedCashTotal: 100,
      enteredCollectedTotal: 100,
      denominationTotal: 100,
      denominationLines: [{ label: "100", count: 1, amount: 100 }],
      otherAmount: 0,
      returnedAmount: 0,
      dayClosureFinalSubmitted: true,
      rtsComplete: true,
      difference: 0,
    },
  });
  assert.match(cert.caption, /EOD cash certificate/);
  assert.ok(cert.table.rows.some((row) => String(row[0]).includes("Cash-recon")));
  assert.ok(cert.table.rows.some((row) => String(row[0]).includes("Note")));
});

test("production war rooms stay locked until COD_EOD_WAR_ROOM_LIVE", () => {
  assert.equal(resolveEodAlertTarget({
    testMode: true,
    forceMode: true,
    warRoomJid: "war@g.us",
    testingGroupJid: COD_EOD_TESTING_GROUP_JID,
    productionLive: true,
  }), COD_EOD_TESTING_GROUP_JID);

  assert.equal(resolveEodAlertTarget({
    testMode: false,
    forceMode: true,
    warRoomJid: "war@g.us",
    testingGroupJid: COD_EOD_TESTING_GROUP_JID,
    productionLive: false,
  }), COD_EOD_TESTING_GROUP_JID);

  assert.equal(resolveEodAlertTarget({
    testMode: false,
    forceMode: false,
    warRoomJid: "war@g.us",
    testingGroupJid: COD_EOD_TESTING_GROUP_JID,
    productionLive: true,
  }), "war@g.us");
});
