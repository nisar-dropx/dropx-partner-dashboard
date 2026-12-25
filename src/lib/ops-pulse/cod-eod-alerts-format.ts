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

/** Dark Store / DSR shape: station · fact · action · @tags. */
function warRoomCaption(stationCode: string, fact: string, action: string, mentionToken?: string | null) {
  const tags = mentionToken?.trim() || "";
  return [stationCode, `* ${fact}`, "", action, tags].filter((line, index, all) => {
    if (line !== "") return true;
    return index > 0 && all[index - 1] !== "";
  }).join("\n");
}

export function formatIncompleteEntryAlert(params: {
  stationCode: string;
  businessDate: string;
  rows: Array<{
    driverId: string;
    driverName: string;
    expectedAmount: number;
    collectedAmount?: number | null;
    opsPulseStatus: string;
    sccStatus?: string | null;
    pendingRecon?: number | null;
    routeCompletedAt: number | null;
  }>;
  mentionToken?: string | null;
}): EodAlertMessage {
  const count = params.rows.length;
  return {
    caption: warRoomCaption(
      params.stationCode,
      `${count} DA${count === 1 ? "" : "s"} closed route over 1 hour ago — cash sheet still open (${params.businessDate})`,
      "Enter denominations on Executive Reconciliation → Cash sheet",
      params.mentionToken,
    ),
    tables: [{
      title: `Cash sheet incomplete · ${params.stationCode}`,
      columns: ["DA name", "COD due", "SCC status / amount", "OpsPulse status / amount", "DA shortage", "Pending since"],
      rows: params.rows.map((row) => {
        const expected = round(Number(row.expectedAmount) || 0);
        const collected = row.collectedAmount == null ? null : round(Number(row.collectedAmount) || 0);
        const opsLabel = row.opsPulseStatus === "Missing" ? "Pending" : row.opsPulseStatus;
        const opsAmount = collected == null ? "—" : moneyInr(collected);
        const sccLabel = row.sccStatus || "Unknown";
        const pendingRecon = row.pendingRecon == null ? null : round(Number(row.pendingRecon) || 0);
        const sccAmount = pendingRecon == null
          ? "—"
          : pendingRecon > 0.01
            ? moneyInr(pendingRecon)
            : "₹0.00";
        const shortage = collected == null
          ? "Pending count"
          : moneyInr(round(expected - collected));
        return [
          row.driverName || row.driverId || "—",
          moneyInr(expected),
          `${sccLabel} / ${sccAmount}`,
          `${opsLabel} / ${opsAmount}`,
          shortage,
          clockIst(row.routeCompletedAt),
        ];
      }),
    }],
  };
}

export function formatDriverValidationStageAlert(params: {
  stationCode: string;
  businessDate: string;
  waitingMinutes: number;
  cashSubmittedAt: number;
  mentionToken?: string | null;
}): EodAlertMessage {
  return {
    caption: warRoomCaption(
      params.stationCode,
      `Cash sheet submitted ${Math.max(1, Math.round(params.waitingMinutes))} min ago — driver validation still open (${params.businessDate})`,
      "Open Executive Reconciliation → Driver validation and clear SCC / CIA",
      params.mentionToken,
    ),
    tables: [{
      title: `Driver validation pending · ${params.stationCode}`,
      columns: ["Check", "Status"],
      rows: [
        ["Cash sheet", `Submitted · ${clockIst(params.cashSubmittedAt)}`],
        ["Driver validation", "Still open"],
        ["Deposit & summary", "Locked until driver validation clears"],
      ],
    }],
  };
}

export function formatDepositSummaryStageAlert(params: {
  stationCode: string;
  businessDate: string;
  waitingMinutes: number;
  driverClearedAt: number;
  depositCheckStatus?: string | null;
  mentionToken?: string | null;
}): EodAlertMessage {
  return {
    caption: warRoomCaption(
      params.stationCode,
      `Driver validation cleared ${Math.max(1, Math.round(params.waitingMinutes))} min ago — deposit & summary still open (${params.businessDate})`,
      "Open Executive Reconciliation → Deposit & summary and final-submit the day",
      params.mentionToken,
    ),
    tables: [{
      title: `Deposit & summary pending · ${params.stationCode}`,
      columns: ["Check", "Status"],
      rows: [
        ["Driver validation", `Cleared · ${clockIst(params.driverClearedAt)}`],
        ["Deposit check", params.depositCheckStatus || "Not run"],
        ["Final submit", "Not yet"],
      ],
    }],
  };
}

export function formatMissingSccAlert(params: {
  stationCode: string;
  businessDate: string;
  rows: Array<{ driverId: string; driverName: string; amount: number }>;
  mentionToken?: string | null;
}): EodAlertMessage {
  const total = round(params.rows.reduce((sum, row) => sum + Number(row.amount || 0), 0));
  const count = params.rows.length;
  return {
    caption: warRoomCaption(
      params.stationCode,
      `${count} DA${count === 1 ? "" : "s"} have ${moneyInr(total)} cash but are not on today's SCC list (${params.businessDate})`,
      "Confirm the correct DA on SCC, then finish cash recon",
      params.mentionToken,
    ),
    tables: [{
      title: `DA missing on SCC · ${params.stationCode}`,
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
  mentionToken?: string | null;
}): EodAlertMessage {
  return {
    caption: warRoomCaption(
      params.stationCode,
      `${params.pendingCount} prior-day shipment${params.pendingCount === 1 ? "" : "s"} still open on Board RTS · ${moneyInr(params.pendingValue)} (${params.businessDate})`,
      "Clear Board RTS before EOD close",
      params.mentionToken,
    ),
    tables: [{
      title: `RTS still pending · ${params.stationCode}`,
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
  mentionToken?: string | null;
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

  const dayClosure = params.summary.dayClosureFinalSubmitted ? "Done" : "Not yet";
  const rts = params.summary.rtsComplete == null ? "Unknown" : params.summary.rtsComplete ? "Clear" : "Still pending";
  const tags = params.mentionToken?.trim() || "";

  return {
    caption: [
      params.stationCode,
      `* EOD cash certificate (${params.businessDate} · DA close ${params.dueTime})`,
      `* Amazon ${moneyInr(params.summary.expectedCashTotal)} · sheet ${moneyInr(params.summary.enteredCollectedTotal)} · difference ${moneyInr(round(params.summary.difference))}`,
      `* Day closure ${dayClosure} · RTS ${rts}`,
      tags,
    ].filter(Boolean).join("\n"),
    tables: [
      {
        title: `EOD cash summary · ${params.stationCode}`,
        columns: ["Check", "Status / value"],
        rows: [
          ["Amazon expected cash", moneyInr(params.summary.expectedCashTotal)],
          ["Cash sheet collected", moneyInr(params.summary.enteredCollectedTotal)],
          ["Notes counted (incl. other)", moneyInr(notesTotal)],
          ["Returned to DA", moneyInr(params.summary.returnedAmount)],
          ["Difference (sheet − Amazon)", moneyInr(params.summary.difference)],
          ["Day closure final submit", dayClosure],
          ["RTS", rts],
        ],
      },
      {
        title: `Denomination count · ${params.stationCode}`,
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

/** One station, one caption and one set of TL mentions for all simultaneous checks. */
export function combineClosingAlerts(station:string, messages:EodAlertMessage[], tags:string|null):EodAlertMessage {
  if (!messages.length) throw new Error("No closing checks to send");
  if (messages.length === 1) return messages[0];
  const lines = messages.flatMap(m => m.caption.split("\n"))
    .filter(line => line && line !== station && line !== tags);
  return {
    caption: [station, ...new Set(lines), tags].filter(Boolean).join("\n"),
    tables: messages.flatMap(m => m.tables),
  };
}
