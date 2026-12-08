import { moneyInr, round } from "./cod-eod-core.ts";

export type EodAlertTable = {
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
};

export type EodAlertMessage = {
  caption: string;
  table: EodAlertTable | null;
};

function clockIst(epochMs: number | null) {
  if (epochMs == null || !Number.isFinite(epochMs)) return "—";
  return new Date(epochMs).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour12: false });
}

export function formatIncompleteEntryAlert(params: {
  stationCode: string;
  businessDate: string;
  rows: Array<{ driverId: string; driverName: string; expectedAmount: number; opsPulseStatus: string; routeCompletedAt: number | null }>;
}): EodAlertMessage {
  return {
    caption: [
      `*EOD incomplete OpsPulse entry* · ${params.stationCode}`,
      `Date ${params.businessDate} IST`,
      "Route closed + 1 hour grace elapsed. Cash sheet still not Completed.",
      "Enter denominations on the executive cash sheet until status is Completed.",
    ].join("\n"),
    table: {
      title: `COD EOD incomplete entry · ${params.stationCode}`,
      columns: ["DA ID", "DA name", "Expected", "OpsPulse", "Route closed"],
      rows: params.rows.map((row) => [
        row.driverId || "—",
        row.driverName || "—",
        moneyInr(row.expectedAmount),
        row.opsPulseStatus,
        clockIst(row.routeCompletedAt),
      ]),
    },
  };
}

export function formatMissingSccAlert(params: {
  stationCode: string;
  businessDate: string;
  rows: Array<{ driverId: string; driverName: string; amount: number }>;
  mentionToken?: string | null;
}): EodAlertMessage {
  const mention = params.mentionToken?.trim() || "@TL";
  return {
    caption: [
      `*SCC roster miss* · ${params.stationCode}`,
      `Date ${params.businessDate} IST`,
      "Cash exists but the DA is not on the SCC getDrivers roster. Verify identity and reconcile.",
      mention,
    ].join("\n"),
    table: {
      title: `COD SCC roster miss · ${params.stationCode}`,
      columns: ["DA ID", "DA name", "Amount"],
      rows: params.rows.map((row) => [
        row.driverId || "—",
        row.driverName || "—",
        moneyInr(row.amount),
      ]),
    },
  };
}

export function formatRtsPendingAlert(params: {
  stationCode: string;
  businessDate: string;
  pendingCount: number;
  pendingValue: number;
}): EodAlertMessage {
  return {
    caption: [
      `*RTS pendency* · ${params.stationCode}`,
      `Date ${params.businessDate} IST`,
      "Clear prior-day RTS on the station board before EOD close.",
    ].join("\n"),
    table: {
      title: `COD RTS pendency · ${params.stationCode}`,
      columns: ["Station", "Pending shipments", "Known value"],
      rows: [[
        params.stationCode,
        params.pendingCount,
        moneyInr(params.pendingValue),
      ]],
    },
  };
}

export function formatEodCertificateAlert(params: {
  stationCode: string;
  businessDate: string;
  dueTime: string;
  summary: {
    expectedCashTotal: number;
    enteredCollectedTotal: number;
    denominationTotal: number;
    denominationLines: Array<{ label: string; count: number; amount: number }>;
    otherAmount: number;
    returnedAmount: number;
    dayClosureFinalSubmitted: boolean;
    rtsComplete: boolean | null;
    difference: number;
  };
}): EodAlertMessage {
  const denomRows = params.summary.denominationLines
    .filter((line) => line.count > 0)
    .map((line) => [`₹${line.label}`, line.count, moneyInr(line.amount)]);
  if (params.summary.otherAmount > 0.01) {
    denomRows.push(["Other", "—", moneyInr(params.summary.otherAmount)]);
  }
  if (!denomRows.length) denomRows.push(["—", "—", "No denomination counts"]);

  return {
    caption: [
      `*EOD cash certificate* · ${params.stationCode}`,
      `Date ${params.businessDate} IST · due ${params.dueTime}`,
      `Expected ${moneyInr(params.summary.expectedCashTotal)} vs entered ${moneyInr(params.summary.enteredCollectedTotal)} (Δ ${moneyInr(round(params.summary.difference))}).`,
      "Aligns with day-closure final submit + eod-closure screenshot checks.",
    ].join("\n"),
    table: {
      title: `COD EOD cash certificate · ${params.stationCode}`,
      columns: ["Metric", "Detail", "Amount"],
      rows: [
        ["Cash-recon expected", "Station total", moneyInr(params.summary.expectedCashTotal)],
        ["Entered collected", "Cash sheet", moneyInr(params.summary.enteredCollectedTotal)],
        ["Denomination total", "Notes counted", moneyInr(params.summary.denominationTotal)],
        ["Returned to DA", "Return notes", moneyInr(params.summary.returnedAmount)],
        ["Difference", "Entered − expected", moneyInr(params.summary.difference)],
        ["Day closure final", params.summary.dayClosureFinalSubmitted ? "Submitted" : "Not submitted", "—"],
        ["RTS complete", params.summary.rtsComplete == null ? "Unknown" : params.summary.rtsComplete ? "Yes" : "No", "—"],
        ...denomRows.map(([label, count, amount]) => [`Note ${label}`, `Count ${count}`, amount]),
      ],
    },
  };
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
