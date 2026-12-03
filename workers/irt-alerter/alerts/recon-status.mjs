/**
 * Alert 4 - Recon Status. Daily 06:00 IST, always sent (even when everything is clean).
 * Yesterday's full day + today so far.
 */
import { fmtDateStr, subtitleLine } from "../lib/format.mjs";
import { RECON_FOOTER, dayTotals, hasReconIssues, reconLines, totalsRows } from "../lib/summary.mjs";

export const MESSAGE_TYPE = "irt_recon_status";

export function buildReconStatus(snap, { nowMs }) {
  const { yesterday, istDate: today, store } = snap;
  const yCounts = snap.shipmentCounts?.[yesterday];
  if (!yCounts) {
    // Never send "all clean" because a call failed.
    return { status: "retry", reason: `yesterday shipments unavailable (${snap.errors?.shipments ?? "not fetched"})` };
  }

  const section = (date, label) => {
    const counts = snap.shipmentCounts?.[date];
    const totals = dayTotals(snap, date);
    const lines = reconLines(counts);
    if (counts && counts.total > 0 && !hasReconIssues(counts)) {
      lines.push({ kind: "green", text: "All shipments clean - no action needed." });
    }
    return { date, dateLabel: fmtDateStr(date), label, rows: totalsRows(totals), shipments: counts?.total ?? totals.shipments, lines, hasIssues: hasReconIssues(counts) };
  };

  const sections = [section(yesterday, "Yesterday")];
  const todayCounts = snap.shipmentCounts?.[today];
  if (todayCounts && todayCounts.total > 0) sections.push(section(today, "Today so far"));

  return {
    status: "send",
    messageType: MESSAGE_TYPE,
    store,
    caption: `${store} - IRT Recon Status (${yesterday})`,
    card: {
      kind: "recon",
      store,
      city: snap.city,
      title: `Recon Status \u00b7 ${store}`,
      subtitle: subtitleLine(snap.city, nowMs),
      sections,
      footer: sections.some((s) => s.hasIssues) ? RECON_FOOTER : null,
    },
  };
}
