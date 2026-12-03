/** Shared helpers for turning a store snapshot into numbers/lines used by several alerts. */
import { fmtPct, plural, pctValue } from "./format.mjs";

const sum = (rows, k) => rows.reduce((n, r) => n + (r[k] ?? 0), 0);

/**
 * Received/stowed/damages/shortages for one receive date.
 * Prefers per-shipment numbers (always as fresh as the stow data used by Alert 2); falls back to the
 * store-summary row when the shipments for that day were not fetched or came back empty.
 */
export function dayTotals(snap, date) {
  const rows = (snap.shipments ?? []).filter((s) => s.receivedDate === date);
  if (rows.length) {
    return { date, source: "shipments", shipments: rows.length, received: sum(rows, "received"), stow: sum(rows, "stow"), dmg: sum(rows, "dmg"), short: sum(rows, "short") };
  }
  const s = (snap.summary ?? []).find((d) => d.date === date);
  if (s) return { date, source: "summary", shipments: s.shipments ?? 0, received: s.received, stow: s.stow, dmg: s.dmg, short: s.short };
  return { date, source: "none", shipments: 0, received: 0, stow: 0, dmg: 0, short: 0 };
}

/** green > 98 %, amber > 95 %, else red (same thresholds as the dashboard card). */
export function stowTone(received, stow) {
  const p = pctValue(stow, received);
  if (!received) return "gray";
  return p > 98 ? "green" : p > 95 ? "amber" : "red";
}

export function totalsRows(t) {
  return [
    { label: "Received", value: t.received.toLocaleString("en-IN") },
    { label: "Stowed", value: t.stow.toLocaleString("en-IN"), badge: { text: fmtPct(t.stow, t.received), tone: stowTone(t.received, t.stow) } },
    { label: "Damages", value: `${t.dmg.toLocaleString("en-IN")} (${fmtPct(t.dmg, t.received)})` },
    { label: "Shortages", value: `${t.short.toLocaleString("en-IN")} (${fmtPct(t.short, t.received)})` },
  ];
}

/**
 * Recon issue lines for a day's shipment counts (summarizeShipments output). Only NON-clean statuses are listed.
 * @returns {{kind: 'amber'|'red'|'blue'|'orange', text: string}[]}
 */
export function reconLines(c) {
  if (!c) return [];
  const out = [];
  const n = (x, one, many) => `${x} ${plural(x, one, many)}`;
  if (c.needReason) out.push({ kind: "amber", text: `${n(c.needReason, "shipment needs", "shipments need")} recon reason – provide recon reason in IRT`, count: c.needReason });
  if (c.needAck) out.push({ kind: "red", text: `${n(c.needAck, "shipment needs", "shipments need")} ACK – acknowledge high-value damages/shortages`, count: c.needAck });
  if (c.reconciledShortage) out.push({ kind: "red", text: `${n(c.reconciledShortage, "shipment")} reconciled with shortage – review and acknowledge`, count: c.reconciledShortage });
  if (c.reconPending) out.push({ kind: "blue", text: `${n(c.reconPending, "shipment")} recon pending – monitor, within 2-day window`, count: c.reconPending });
  if (c.stale) out.push({ kind: "orange", text: `${n(c.stale, "shipment")} stale – overdue, needs follow-up`, count: c.stale });
  return out;
}

export function hasReconIssues(c) {
  return Boolean(c && (c.needReason || c.needAck || c.reconciledShortage || c.reconPending || c.stale));
}

export const RECON_FOOTER =
  "Recon pending means the shipment is within 2 days – normal D-1 lag. Log recon reason immediately for need-recon-reason shipments.";
