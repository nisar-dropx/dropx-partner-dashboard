import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { formatIncompleteEntryAlert, formatRtsPendingAlert } from "./cod-eod-alerts-format.ts";
import { eodAlertSendBody, eodAlertTablePng } from "./cod-eod-alert-images.ts";

test("EOD alert tables render as PNG images with caption-only text", async () => {
  const incomplete = formatIncompleteEntryAlert({
    stationCode: "TIRC",
    businessDate: "2026-12-08",
    rows: [{ driverId: "1", driverName: "Asha", expectedAmount: 250, opsPulseStatus: "Missing", routeCompletedAt: Date.parse("2026-12-08T18:00:00+05:30") }],
  });
  const png = Buffer.from(await eodAlertTablePng(incomplete.table), "base64");
  const meta = await sharp(png).metadata();
  assert.equal(meta.format, "png");
  assert.ok(meta.width > 100);
  assert.ok(meta.height > 40);

  const body = await eodAlertSendBody(incomplete, true);
  assert.match(body.caption, /^\[TEST\]/);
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
  assert.match(body.caption, /RTS pendency/);
  assert.doesNotMatch(body.caption, /```/);
  const meta = await sharp(Buffer.from(body.image_base64, "base64")).metadata();
  assert.equal(meta.format, "png");
});
