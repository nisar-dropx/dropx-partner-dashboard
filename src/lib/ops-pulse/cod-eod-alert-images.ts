import { reportPngBase64, tableReportSvg } from "../report-bot/lm-report-image.ts";
import type { EodAlertMessage, EodAlertTable } from "./cod-eod-alerts-format.ts";

export async function eodAlertTablePng(table: EodAlertTable) {
  return reportPngBase64(await tableReportSvg(table.title, table.columns, table.rows, [], () => null, 0, true));
}

/** Build WhatsApp send body: PNG table + caption description (no ASCII table). */
export async function eodAlertSendBody(message: EodAlertMessage, testMode = false) {
  const caption = testMode ? `[TEST]\n${message.caption}` : message.caption;
  if (!message.table) return { caption, text: caption };
  const image_base64 = await eodAlertTablePng(message.table);
  return { caption, image_base64, mime: "image/png" as const };
}
