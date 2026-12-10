import { moneyInr, parseHhMm, istMinutes, round } from "./cod-eod-core.ts";

export type DenominationCounts = {
  cash_500_count?: number | null;
  cash_200_count?: number | null;
  cash_100_count?: number | null;
  cash_50_count?: number | null;
  cash_20_count?: number | null;
  cash_10_count?: number | null;
  cash_other_amount?: number | null;
  return_cash_500_count?: number | null;
  return_cash_200_count?: number | null;
  return_cash_100_count?: number | null;
  return_cash_50_count?: number | null;
  return_cash_20_count?: number | null;
  return_cash_10_count?: number | null;
  return_cash_other_amount?: number | null;
  collected_amount?: number | null;
};

const DENOM: Array<{ key: keyof DenominationCounts; face: number; label: string }> = [
  { key: "cash_500_count", face: 500, label: "500" },
  { key: "cash_200_count", face: 200, label: "200" },
  { key: "cash_100_count", face: 100, label: "100" },
  { key: "cash_50_count", face: 50, label: "50" },
  { key: "cash_20_count", face: 20, label: "20" },
  { key: "cash_10_count", face: 10, label: "10" },
];

const RETURN_DENOM: Array<{ key: keyof DenominationCounts; face: number }> = [
  { key: "return_cash_500_count", face: 500 },
  { key: "return_cash_200_count", face: 200 },
  { key: "return_cash_100_count", face: 100 },
  { key: "return_cash_50_count", face: 50 },
  { key: "return_cash_20_count", face: 20 },
  { key: "return_cash_10_count", face: 10 },
];

function count(value: number | null | undefined) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

export function denominationBreakdown(rows: DenominationCounts[]) {
  const received = Object.fromEntries(DENOM.map((d) => [d.label, 0])) as Record<string, number>;
  let other = 0;
  let returned = 0;
  let collected = 0;
  for (const row of rows) {
    for (const d of DENOM) received[d.label] += count(row[d.key]);
    other = round(other + (Number(row.cash_other_amount) || 0));
    for (const d of RETURN_DENOM) returned = round(returned + count(row[d.key]) * d.face);
    returned = round(returned + (Number(row.return_cash_other_amount) || 0));
    collected = round(collected + (Number(row.collected_amount) || 0));
  }
  const lines = DENOM.map((d) => ({
    label: d.label,
    count: received[d.label],
    amount: round(received[d.label] * d.face),
  }));
  const receivedTotal = round(lines.reduce((sum, line) => sum + line.amount, 0) + other);
  return { lines, other, returned, collected, receivedTotal };
}

/** Last 15-minute cron slot before midnight IST (23:45) so EOD certificate still ships before date rollover. */
export const COD_EOD_CERTIFICATE_CUTOFF_MINUTES = 23 * 60 + 45;

export function eodCertificateReady(params: {
  now: Date;
  driverReconDueTime: string | null | undefined;
  alreadySentAt: number | null;
  expectedCashTotal: number;
  denominationRows: DenominationCounts[];
  dayClosureFinalSubmitted: boolean;
  rtsComplete: boolean | null;
}) {
  if (params.alreadySentAt != null && Number.isFinite(params.alreadySentAt)) {
    return { due: false as const, reason: "EOD certificate already sent for this station/day." };
  }
  const dueMinutes = parseHhMm(params.driverReconDueTime);
  if (dueMinutes == null) {
    return { due: false as const, reason: "driver_recon_due_time is not configured." };
  }
  const nowMinutes = istMinutes(params.now);
  if (nowMinutes < dueMinutes) {
    return { due: false as const, reason: "Before DA reconciliation closing time." };
  }
  const stationClosed = params.dayClosureFinalSubmitted && params.rtsComplete !== false;
  const midnightCutoffReached = nowMinutes >= COD_EOD_CERTIFICATE_CUTOFF_MINUTES;
  if (!stationClosed && !midnightCutoffReached) {
    return {
      due: false as const,
      reason: "Waiting for day closure final submit and RTS clear (up to 12:00 AM IST).",
    };
  }
  const denoms = denominationBreakdown(params.denominationRows);
  return {
    due: true as const,
    reason: stationClosed
      ? "Station closed after DA recon due time — send EOD cash certificate."
      : "Pre-midnight cutoff reached (23:45 IST) — send final EOD cash certificate.",
    payload: {
      expectedCashTotal: round(params.expectedCashTotal),
      enteredCollectedTotal: denoms.collected,
      denominationTotal: denoms.receivedTotal,
      denominationLines: denoms.lines,
      otherAmount: denoms.other,
      returnedAmount: denoms.returned,
      dayClosureFinalSubmitted: params.dayClosureFinalSubmitted,
      rtsComplete: params.rtsComplete,
      difference: round(denoms.collected - params.expectedCashTotal),
    },
  };
}

export function formatCertificateSummary(payload: {
  expectedCashTotal: number;
  enteredCollectedTotal: number;
  denominationTotal: number;
  denominationLines: Array<{ label: string; count: number; amount: number }>;
  otherAmount: number;
  returnedAmount: number;
  dayClosureFinalSubmitted: boolean;
  rtsComplete: boolean | null;
  difference: number;
}) {
  const denomText = payload.denominationLines
    .filter((line) => line.count > 0)
    .map((line) => `${line.label}×${line.count}=${moneyInr(line.amount)}`)
    .join(" · ");
  return [
    `Amazon expected cash: ${moneyInr(payload.expectedCashTotal)}`,
    `Cash sheet collected: ${moneyInr(payload.enteredCollectedTotal)}`,
    `Notes counted (incl. other): ${moneyInr(payload.denominationTotal)}`,
    denomText ? `Notes: ${denomText}` : "Notes: no denomination counts entered",
    payload.returnedAmount > 0.01 ? `Returned to DA: ${moneyInr(payload.returnedAmount)}` : null,
    `Difference (sheet − Amazon): ${moneyInr(payload.difference)}`,
    `Day closure final submit: ${payload.dayClosureFinalSubmitted ? "Done" : "Not yet"}`,
    `RTS: ${payload.rtsComplete == null ? "Unknown" : payload.rtsComplete ? "Clear" : "Still pending"}`,
  ].filter(Boolean).join("\n");
}
