import { moneyInr, round } from "./cod-eod-core.ts";
import { formatCertificateSummary } from "./cod-eod-certificate.ts";

function table(headers: string[], rows: string[][]) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] || "").length)));
  const line = (cells: string[]) => cells.map((c, i) => (c || "").padEnd(widths[i])).join("  ");
  return [line(headers), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n");
}

export function formatIncompleteEntryAlert(params: {
  stationCode: string;
  businessDate: string;
  rows: Array<{ driverId: string; driverName: string; expectedAmount: number; opsPulseStatus: string; routeCompletedAt: number | null }>;
}) {
  const body = table(
    ["DA ID", "DA name", "Expected", "OpsPulse", "Route closed"],
    params.rows.map((row) => [
      row.driverId || "—",
      row.driverName || "—",
      moneyInr(row.expectedAmount),
      row.opsPulseStatus,
      row.routeCompletedAt
        ? new Date(row.routeCompletedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour12: false })
        : "—",
    ])
  );
  return [
    `*EOD incomplete OpsPulse entry* · ${params.stationCode}`,
    `Date ${params.businessDate} IST`,
    "Route closed + 1 hour grace elapsed. Cash sheet still not Completed.",
    "```",
    body,
    "```",
    "Enter denominations on the executive cash sheet until status is Completed.",
  ].join("\n");
}

export function formatMissingSccAlert(params: {
  stationCode: string;
  businessDate: string;
  rows: Array<{ driverId: string; driverName: string; amount: number }>;
  mentionToken?: string | null;
}) {
  const body = table(
    ["DA ID", "DA name", "Amount"],
    params.rows.map((row) => [row.driverId || "—", row.driverName || "—", moneyInr(row.amount)])
  );
  const mention = params.mentionToken ? `\n${params.mentionToken}` : "\n@TL";
  return [
    `*SCC roster miss* · ${params.stationCode}`,
    `Date ${params.businessDate} IST`,
    "Cash exists but the DA is not on the SCC getDrivers roster. Verify identity and reconcile.",
    "```",
    body,
    "```",
    mention.trim(),
  ].join("\n");
}

export function formatRtsPendingAlert(params: {
  stationCode: string;
  businessDate: string;
  pendingCount: number;
  pendingValue: number;
}) {
  return [
    `*RTS pendency* · ${params.stationCode}`,
    `Date ${params.businessDate} IST`,
    `${params.pendingCount} BoardRTS shipment(s) still pending · known value ${moneyInr(params.pendingValue)}.`,
    "Clear prior-day RTS on the station board before EOD close.",
  ].join("\n");
}

export function formatEodCertificateAlert(params: {
  stationCode: string;
  businessDate: string;
  dueTime: string;
  summary: ReturnType<typeof formatCertificateSummary> extends string ? Parameters<typeof formatCertificateSummary>[0] : never;
}) {
  return [
    `*EOD cash certificate* · ${params.stationCode}`,
    `Date ${params.businessDate} IST · due ${params.dueTime}`,
    formatCertificateSummary(params.summary),
    `Station total check: expected ${moneyInr(params.summary.expectedCashTotal)} vs entered ${moneyInr(params.summary.enteredCollectedTotal)} (Δ ${moneyInr(round(params.summary.difference))}).`,
    "Aligns with day-closure final submit + eod-closure screenshot checks (date today, liability zero, station visible).",
  ].join("\n");
}

/** Production war rooms stay locked until COD_EOD_WAR_ROOM_LIVE=1. */
export function resolveEodAlertTarget(params: {
  testMode: boolean;
  forceMode: boolean;
  warRoomJid: string | null;
  testingGroupJid: string;
  productionLive: boolean;
}) {
  if (params.testMode || !params.productionLive) return params.testingGroupJid;
  if (params.forceMode || params.productionLive) return params.warRoomJid || params.testingGroupJid;
  return params.testingGroupJid;
}
