import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { formatEodCertificateAlert, formatIncompleteEntryAlert, formatRtsPendingAlert } from "./cod-eod-alerts-format.ts";
import { eodAlertSendBody, eodAlertTablePng, eodAlertTablesPng } from "./cod-eod-alert-images.ts";

test("EOD alert tables render as sharp PNG images with caption-only text", async () => {
  const incomplete = formatIncompleteEntryAlert({
    stationCode: "TIRC",
    businessDate: "2026-12-08",
    rows: [{ driverId: "1", driverName: "Asha", expectedAmount: 250, opsPulseStatus: "Missing", routeCompletedAt: Date.parse("2026-12-08T18:00:00+05:30") }],
  });
  const png = Buffer.from(await eodAlertTablePng(incomplete.tables[0]), "base64");
  const meta = await sharp(png).metadata();
  assert.equal(meta.format, "png");
  // 2× density on a 920px SVG should land well above the old ~500–700px blurry exports.
  assert.ok(meta.width >= 1400, `expected sharp width, got ${meta.width}`);
  assert.ok(meta.height > 80);

  const body = await eodAlertSendBody(incomplete, true);
  assert.match(body.caption, /^\[TEST\]/);
  assert.match(body.caption, /cash sheet still open/);
  assert.match(body.caption, /Enter denominations on Executive Reconciliation/);
  assert.equal(body.mime, "image/png");
  assert.ok(body.image_base64?.length > 100);
  assert.equal("text" in body && body.text != null && body.image_base64 == null, false);
});

test("RTS summary also ships as an image table", async () => {
  const rts = formatRtsPendingAlert({
    stationCode: "TIRC",
    businessDate: "2026-12-08",
    pendingCount: 4,
    pendingValue: 1200.5,
  });
  const body = await eodAlertSendBody(rts, false);
  assert.match(body.caption, /still open on Board RTS/);
  assert.doesNotMatch(body.caption, /```/);
  const meta = await sharp(Buffer.from(body.image_base64, "base64")).metadata();
  assert.equal(meta.format, "png");
  assert.ok(meta.width >= 1400);
});

test("certificate composites summary + denomination tables into one sharp PNG", async () => {
  const cert = formatEodCertificateAlert({
    stationCode: "TIRC",
    businessDate: "2026-12-08",
    dueTime: "21:00",
    summary: {
      expectedCashTotal: 12840.5,
      enteredCollectedTotal: 12840.5,
      denominationTotal: 12840.5,
      denominationLines: [
        { label: "500", count: 20, amount: 10000 },
        { label: "200", count: 10, amount: 2000 },
        { label: "100", count: 8, amount: 800 },
      ],
      otherAmount: 40.5,
      returnedAmount: 0,
      dayClosureFinalSubmitted: false,
      rtsComplete: false,
      difference: 0,
    },
  });
  assert.equal(cert.tables.length, 2);
  const png = Buffer.from(await eodAlertTablesPng(cert.tables), "base64");
  const meta = await sharp(png).metadata();
  assert.equal(meta.format, "png");
  assert.ok(meta.width >= 1400);
  assert.ok(meta.height > 400);
});
