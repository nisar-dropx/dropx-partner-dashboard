import test from "node:test";
import assert from "node:assert/strict";
import {
  formatEodCertificateAlert,
  combineClosingAlerts,
  formatIncompleteEntryAlert,
  formatMissingSccAlert,
  formatRtsPendingAlert,
  resolveEodAlertTarget,
} from "./cod-eod-alerts-format.ts";
import { COD_EOD_TESTING_GROUP_JID } from "./cod-eod-core.ts";

test("alert captions follow Dark Store war-room tone and tag like DSR", () => {
  const tags = "@919111111111 @919222222222";
  const incomplete = formatIncompleteEntryAlert({
    stationCode: "KTUO",
    businessDate: "2026-12-08",
    rows: [{ driverId: "1", driverName: "Asha", expectedAmount: 100.5, opsPulseStatus: "Missing", routeCompletedAt: Date.parse("2026-12-08T18:00:00+05:30") }],
    mentionToken: tags,
  });
  assert.equal(incomplete.caption.split("\n")[0], "KTUO");
  assert.match(incomplete.caption, /^\* 1 DA closed route over 1 hour ago/m);
  assert.match(incomplete.caption, /Enter denominations on Executive Reconciliation/);
  assert.match(incomplete.caption, /@919111111111 @919222222222$/);
  assert.doesNotMatch(incomplete.caption, /OpsPulse entry|Business date|grace elapsed/i);
  assert.equal(incomplete.caption.includes("```"), false);
  assert.deepEqual(incomplete.tables[0].columns, ["DA name", "COD due", "SCC status / amount", "OpsPulse status / amount", "DA shortage", "Pending since"]);
  assert.match(String(incomplete.tables[0].rows[0][3]), /^Pending \//);
  assert.match(incomplete.tables[0].title, /^Cash sheet incomplete · KTUO$/);

  const missing = formatMissingSccAlert({
    stationCode: "TIRC",
    businessDate: "2026-12-08",
    rows: [{ driverId: "9", driverName: "Ravi", amount: 55 }],
    mentionToken: tags,
  });
  assert.equal(missing.caption.split("\n")[0], "TIRC");
  assert.match(missing.caption, /not on today's SCC list/);
  assert.match(missing.caption, /Confirm the correct DA on SCC/);
  assert.match(missing.caption, /@919111111111 @919222222222$/);
  assert.doesNotMatch(missing.caption, /getDrivers|roster miss|@TL$/i);
  assert.equal(missing.tables[0].rows[0][2], "₹55.00");

  const rts = formatRtsPendingAlert({
    stationCode: "TIRC",
    businessDate: "2026-12-08",
    pendingCount: 3,
    pendingValue: 450,
    mentionToken: tags,
  });
  assert.equal(rts.caption.split("\n")[0], "TIRC");
  assert.match(rts.caption, /still open on Board RTS/);
  assert.match(rts.caption, /Clear Board RTS before EOD close/);
  assert.match(rts.caption, /@919111111111 @919222222222$/);
  assert.equal(rts.tables[0].rows[0][1], 3);

  const cert = formatEodCertificateAlert({
    stationCode: "TIRC",
    businessDate: "2026-12-08",
    dueTime: "21:00",
    summary: {
      expectedCashTotal: 140.5,
      enteredCollectedTotal: 140.5,
      denominationTotal: 140.5,
      denominationLines: [{ label: "100", count: 1, amount: 100 }],
      otherAmount: 40.5,
      returnedAmount: 0,
      dayClosureFinalSubmitted: true,
      rtsComplete: true,
      difference: 0,
    },
    mentionToken: tags,
  });
  assert.equal(cert.caption.split("\n")[0], "TIRC");
  assert.match(cert.caption, /EOD cash certificate/);
  assert.match(cert.caption, /Amazon ₹140\.50 · sheet ₹140\.50 · difference ₹0\.00/);
  assert.match(cert.caption, /@919111111111 @919222222222$/);
  assert.equal(cert.tables.length, 2);
  assert.ok(cert.tables[1].rows.some((row) => String(row[0]) === "Total notes" && String(row[2]) === "₹140.50"));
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

test("closing checks combine into one caption and one set of tags without dropping evidence",()=>{
  const tags="@111 @222";
  const common={stationCode:"KTUB",businessDate:"2026-12-25",mentionToken:tags};
  const messages=[
    formatRtsPendingAlert({...common,pendingCount:3,pendingValue:350}),
    formatMissingSccAlert({...common,rows:[{driverId:"1",driverName:"A",amount:250}]}),
  ];
  const combined=combineClosingAlerts("KTUB",messages,tags);
  assert.deepEqual(combined.tables,messages.flatMap(m=>m.tables));
  assert.equal(combined.caption.split(tags).length,2);
  assert.equal(combined.caption.split("KTUB").length,2);
  assert.match(combined.caption,/Clear Board RTS/);
  assert.match(combined.caption,/Confirm the correct DA/);
});
