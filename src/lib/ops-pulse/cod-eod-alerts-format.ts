import { moneyInr, round } from "./cod-eod-core.ts";

export type EodAlertTable = {
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
};

export type EodAlertMessage = {
  caption: string;
  /** One or more tables rendered as a single sharp PNG. */
  tables: EodAlertTable[];
};

function clockIst(epochMs: number | null) {
  if (epochMs == null || !Number.isFinite(epochMs)) return "—";
  return new Date(epochMs).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatIncompleteEntryAlert(params: {
  stationCode: string;
  businessDate: string;
  rows: Array<{ driverId: string; driverName: string; expectedAmount: number; opsPulseStatus: string; routeCompletedAt: number | null }>;
}): EodAlertMessage {
  return {
    caption: [
      `*Cash sheet still incomplete* · ${params.stationCode}`,
      `Business date ${params.businessDate} (IST)`,
      `${params.rows.length} DA(s) finished the route over 1 hour ago, but the executive cash sheet is not Completed.`,
      "Open Executive Reconciliation → enter denominations → save until status shows Completed.",
    ].join("\n"),
    tables: [{
      title: `${params.stationCode} · cash sheet incomplete`,
      columns: ["DA ID", "DA name", "Expected ₹", "Cash sheet", "Route closed"],
      rows: params.rows.map((row) => [
        row.driverId || "—",
        row.driverName || "—",
        moneyInr(row.expectedAmount),
        row.opsPulseStatus === "Missing" ? "Not entered" : row.opsPulseStatus,
        clockIst(row.routeCompletedAt),
      ]),
    }],
  };
}

export function formatMissingSccAlert(params: {
  stationCode: string;
  businessDate: string;
  rows: Array<{ driverId: string; driverName: string; amount: number }>;
  mentionToken?: string | null;
}): EodAlertMessage {
  const mention = params.mentionToken?.trim() || "@TL";
  const total = round(params.rows.reduce((sum, row) => sum + Number(row.amount || 0), 0));
  return {
    caption: [
      `*Cash found · DA missing on SCC* · ${params.stationCode}`,
      `Business date ${params.businessDate} (IST)`,
      `${params.rows.length} DA(s) have ${moneyInr(total)} cash, but they are not on today's Amazon SCC driver list for this station.`,
      "Confirm the correct DA ID / name on SCC, then complete cash recon.",
      mention,
    ].join("\n"),
    tables: [{
      title: `${params.stationCode} · DA missing on SCC`,
      columns: ["DA ID", "DA name", "Cash ₹"],
      rows: params.rows.map((row) => [
        row.driverId || "—",
        row.driverName || "—",
        moneyInr(row.amount),
      ]),
    }],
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
      `*RTS still pending* · ${params.stationCode}`,
      `Business date ${params.businessDate} (IST)`,
      `${params.pendingCount} prior-day shipment(s) are still open on the station board (known value ${moneyInr(params.pendingValue)}).`,
      "Clear Board RTS before EOD close.",
    ].join("\n"),
    tables: [{
      title: `${params.stationCode} · RTS still pending`,
      columns: ["Station", "Shipments pending", "Known value ₹"],
      rows: [[
        params.stationCode,
        params.pendingCount,
        moneyInr(params.pendingValue),
      ]],
    }],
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
  // denominationTotal already includes otherAmount from denominationBreakdown().
  const notesTotal = round(params.summary.denominationTotal);
  const denomRows = params.summary.denominationLines
    .filter((line) => line.count > 0)
    .map((line) => [`₹${line.label}`, String(line.count), moneyInr(line.amount)]);
  if (params.summary.otherAmount > 0.01) {
    denomRows.push(["Other", "—", moneyInr(params.summary.otherAmount)]);
  }
  if (!denomRows.length) denomRows.push(["—", "—", "None entered"]);
  denomRows.push(["Total notes", "—", moneyInr(notesTotal)]);

  return {
    caption: [
      `*EOD cash certificate* · ${params.stationCode}`,
      `Business date ${params.businessDate} (IST) · DA close ${params.dueTime}`,
      `Amazon expected ${moneyInr(params.summary.expectedCashTotal)} · cash sheet ${moneyInr(params.summary.enteredCollectedTotal)} · difference ${moneyInr(round(params.summary.difference))}.`,
      `Day closure final submit: ${params.summary.dayClosureFinalSubmitted ? "Done" : "Not yet"} · RTS: ${params.summary.rtsComplete == null ? "Unknown" : params.summary.rtsComplete ? "Clear" : "Still pending"}.`,
    ].join("\n"),
    tables: [
      {
        title: `${params.stationCode} · EOD cash summary`,
        columns: ["Check", "Status / value"],
        rows: [
          ["Amazon expected cash", moneyInr(params.summary.expectedCashTotal)],
          ["Cash sheet collected", moneyInr(params.summary.enteredCollectedTotal)],
          ["Notes counted (incl. other)", moneyInr(notesTotal)],
          ["Returned to DA", moneyInr(params.summary.returnedAmount)],
          ["Difference (sheet − Amazon)", moneyInr(params.summary.difference)],
          ["Day closure final submit", params.summary.dayClosureFinalSubmitted ? "Done" : "Not yet"],
          ["RTS", params.summary.rtsComplete == null ? "Unknown" : params.summary.rtsComplete ? "Clear" : "Still pending"],
        ],
      },
      {
        title: `${params.stationCode} · denomination count`,
        columns: ["Note", "Count", "Amount ₹"],
        rows: denomRows,
      },
    ],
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
