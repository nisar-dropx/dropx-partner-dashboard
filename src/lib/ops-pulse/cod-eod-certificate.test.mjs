import test from "node:test";
import assert from "node:assert/strict";
import { denominationBreakdown, eodCertificateReady, formatCertificateSummary } from "./cod-eod-certificate.ts";

test("denomination totals use face values and ignore invalid counts", () => {
  const total = denominationBreakdown([
    { cash_500_count: 2, cash_200_count: 1, cash_100_count: -3, cash_other_amount: 15.555, collected_amount: 1215.56, return_cash_100_count: 1 },
  ]);
  assert.equal(total.receivedTotal, 1215.56);
  assert.equal(total.lines.find((l) => l.label === "500").amount, 1000);
  assert.equal(total.returned, 100);
  assert.equal(total.collected, 1215.56);
});

test("EOD certificate waits for closure up to 12am cutoff and sends once", () => {
  const before = eodCertificateReady({
    now: new Date("2026-12-08T20:59:00+05:30"),
    driverReconDueTime: "21:00",
    alreadySentAt: null,
    expectedCashTotal: 1000,
    denominationRows: [{ cash_500_count: 2, collected_amount: 1000 }],
    dayClosureFinalSubmitted: true,
    rtsComplete: true,
  });
  assert.equal(before.due, false);

  const stillOpenAt2100 = eodCertificateReady({
    now: new Date("2026-12-08T21:00:00+05:30"),
    driverReconDueTime: "21:00",
    alreadySentAt: null,
    expectedCashTotal: 1000,
    denominationRows: [{ cash_500_count: 2, collected_amount: 1000 }],
    dayClosureFinalSubmitted: false,
    rtsComplete: false,
  });
  assert.equal(stillOpenAt2100.due, false);

  const stillRtsPendingAt2330 = eodCertificateReady({
    now: new Date("2026-12-08T23:30:00+05:30"),
    driverReconDueTime: "21:00",
    alreadySentAt: null,
    expectedCashTotal: 1000,
    denominationRows: [{ cash_500_count: 2, collected_amount: 1000 }],
    dayClosureFinalSubmitted: true,
    rtsComplete: false,
  });
  assert.equal(stillRtsPendingAt2330.due, false);

  const readyWhenClosed = eodCertificateReady({
    now: new Date("2026-12-08T22:15:00+05:30"),
    driverReconDueTime: "21:00",
    alreadySentAt: null,
    expectedCashTotal: 1000,
    denominationRows: [{ cash_500_count: 2, collected_amount: 1000 }],
    dayClosureFinalSubmitted: true,
    rtsComplete: true,
  });
  assert.equal(readyWhenClosed.due, true);
  assert.equal(readyWhenClosed.payload.difference, 0);

  const cutoffBeforeMidnight = eodCertificateReady({
    now: new Date("2026-12-08T23:45:00+05:30"),
    driverReconDueTime: "21:00",
    alreadySentAt: null,
    expectedCashTotal: 1000,
    denominationRows: [{ cash_500_count: 2, collected_amount: 1000 }],
    dayClosureFinalSubmitted: false,
    rtsComplete: false,
  });
  assert.equal(cutoffBeforeMidnight.due, true);

  const again = eodCertificateReady({
    now: new Date("2026-12-08T23:55:00+05:30"),
    driverReconDueTime: "21:00",
    alreadySentAt: Date.parse("2026-12-08T22:15:00+05:30"),
    expectedCashTotal: 1000,
    denominationRows: [],
    dayClosureFinalSubmitted: true,
    rtsComplete: true,
  });
  assert.equal(again.due, false);
});

test("certificate summary mentions expected vs entered totals", () => {
  const text = formatCertificateSummary({
    expectedCashTotal: 1000,
    enteredCollectedTotal: 990,
    denominationTotal: 1000,
    denominationLines: [{ label: "500", count: 2, amount: 1000 }],
    otherAmount: 0,
    returnedAmount: 0,
    dayClosureFinalSubmitted: false,
    rtsComplete: null,
    difference: -10,
  });
  assert.match(text, /Amazon expected cash/);
  assert.match(text, /500×2/);
  assert.match(text, /RTS: Unknown/);
});
