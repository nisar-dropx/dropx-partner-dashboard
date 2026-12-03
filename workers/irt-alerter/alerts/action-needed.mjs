/**
 * Alert 1 - Action Needed. Daily 06:30 IST, sent ONLY when high-value pending ACKs exist
 * (decision: the design file's trigger, not the spec's "always send").
 */
import { fmtDateStr, subtitleLine } from "../lib/format.mjs";
import { dayTotals, reconLines, totalsRows } from "../lib/summary.mjs";

export const MESSAGE_TYPE = "irt_action_needed";

export const ACK_FOOTER = "Pending ACKs are not date-filtered – stow flags for yesterday (D-1). Please acknowledge immediately.";

export function buildActionNeeded(snap, { nowMs }) {
  const { store, yesterday } = snap;
  if (!snap.alerts) return { status: "retry", reason: `alerts unavailable (${snap.errors?.alerts ?? "not fetched"})` };

  const acks = snap.alerts.pendingAcks;
  // Only damage + shortage are shown on the card, so only they trigger it (the API total also counts `iog`).
  const ackTotal = Math.max(0, Number(acks?.dmg ?? 0)) + Math.max(0, Number(acks?.short ?? 0));
  if (!acks || ackTotal <= 0) return { status: "skip", reason: "no pending high-value damage/shortage ACKs" };

  const ackRows = [];
  if (acks.short > 0) {
    ackRows.push({
      kind: "red",
      title: `High-value Shortage: ${acks.short} pending ACK`,
      desc: "Short units on items over ₹2,000 awaiting acknowledgement",
    });
  }
  if (acks.dmg > 0) {
    ackRows.push({
      kind: "amber",
      title: `High-value Damage: ${acks.dmg} pending ACK`,
      desc: "Damaged units on items over ₹2,000 awaiting acknowledgement",
    });
  }
  // `iog` pending ACKs exist in the API but the requested alert only covers damages and shortages.

  const counts = snap.shipmentCounts?.[yesterday];
  const lines = reconLines(counts);
  const totals = dayTotals(snap, yesterday);

  return {
    status: "send",
    messageType: MESSAGE_TYPE,
    store,
    caption: `${store} - IRT Action Needed: ${ackTotal} pending ACK${ackTotal === 1 ? "" : "s"}`,
    card: {
      kind: "action",
      store,
      city: snap.city,
      title: `IRT Action Needed \u00b7 ${store}`,
      subtitle: subtitleLine(snap.city, nowMs),
      ackRows,
      reconLines: lines,
      totalsDate: fmtDateStr(yesterday),
      totals: totalsRows(totals),
      footer: ACK_FOOTER,
    },
  };
}
