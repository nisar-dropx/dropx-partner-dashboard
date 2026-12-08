import sharp from "sharp";
import { tableReportSvg } from "../report-bot/lm-report-image.ts";
import type { EodAlertMessage, EodAlertTable } from "./cod-eod-alerts-format.ts";

/** WhatsApp compresses photos — render EOD tables larger and at 2× density so they stay readable. */
const EOD_MIN_WIDTH = 920;
const EOD_DENSITY = 192;
const EOD_GAP = 12;

async function sharpTableBuffer(table: EodAlertTable) {
  const svg = await tableReportSvg(table.title, table.columns, table.rows, [], () => null, EOD_MIN_WIDTH, true);
  return sharp(Buffer.from(svg), { density: EOD_DENSITY }).png({ compressionLevel: 6, adaptiveFiltering: true }).toBuffer();
}

export async function eodAlertTablePng(table: EodAlertTable) {
  return (await sharpTableBuffer(table)).toString("base64");
}

export async function eodAlertTablesPng(tables: EodAlertTable[]) {
  if (!tables.length) throw new Error("EOD alert image requires at least one table.");
  const buffers = await Promise.all(tables.map((table) => sharpTableBuffer(table)));
  if (buffers.length === 1) return buffers[0].toString("base64");

  const metas = await Promise.all(buffers.map((input) => sharp(input).metadata()));
  const width = Math.max(...metas.map((meta) => meta.width || 0));
  const height = metas.reduce((sum, meta, index) => sum + (meta.height || 0) + (index ? EOD_GAP : 0), 0);
  let top = 0;
  const composites = [];
  for (let index = 0; index < buffers.length; index += 1) {
    const meta = metas[index];
    const input = meta.width === width
      ? buffers[index]
      : await sharp(buffers[index]).resize({ width, background: "#ffffff" }).extend({
        top: 0,
        bottom: 0,
        left: 0,
        right: width - (meta.width || 0),
        background: "#ffffff",
      }).png().toBuffer();
    composites.push({ input, left: 0, top });
    top += (meta.height || 0) + EOD_GAP;
  }

  return (await sharp({
    create: { width, height, channels: 4, background: "#ffffff" },
  }).composite(composites).png({ compressionLevel: 6, adaptiveFiltering: true }).toBuffer()).toString("base64");
}

/** Build WhatsApp send body: sharp PNG table(s) + caption (no ASCII table). */
export async function eodAlertSendBody(message: EodAlertMessage, testMode = false) {
  const caption = testMode ? `[TEST]\n${message.caption}` : message.caption;
  if (!message.tables.length) return { caption, text: caption };
  const image_base64 = await eodAlertTablesPng(message.tables);
  return { caption, image_base64, mime: "image/png" as const };
}
