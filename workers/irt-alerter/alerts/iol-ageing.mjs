/**
 * Alert 3 - IOL Ageing. Daily 07:00 IST, always sent.
 * Shows only items on ground MORE than 2 days (2-7d, 7-14d, >14d). The 1-2 day bucket is never shown.
 */
import { subtitleLine } from "../lib/format.mjs";

export const MESSAGE_TYPE = "irt_iol_ageing";

const ROWS = ["BIN.IOL", "TransferTote", "DMG001"];
const BUCKETS = [
  { key: "2-7 days", label: "2-7d", tone: "neutral" },
  { key: "7-14 days", label: "7-14d", tone: "orange" },
  { key: "> 14 days", label: ">14d", tone: "red" },
];

const IOL_FOOTER = "Items on ground more than 2 days need immediate action. 1-2 day items are excluded from this report.";

export function buildIolAgeing(snap, { nowMs }) {
  const { store } = snap;
  if (!snap.iol) return { status: "retry", reason: `IOL unavailable (${snap.errors?.iol ?? "not fetched"})` };

  const byName = Object.fromEntries(snap.iol.rows.map((r) => [r.name, r.cells ?? {}]));
  const cell = (cells, k) => {
    const n = Number(cells?.[k] ?? 0);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  const rows = ROWS.map((name) => ({
    name,
    cells: BUCKETS.map((b) => ({ value: cell(byName[name], b.key), tone: b.tone })),
  }));

  const grand = byName["Grand Total"];
  const totals = BUCKETS.map((b) => (grand ? cell(grand, b.key) : rows.reduce((n, r) => n + r.cells[BUCKETS.indexOf(b)].value, 0)));

  // Any other inventory type (not one of the three) is shown as one "Other" row so the table adds up to the total.
  const other = totals.map((t, i) => t - rows.reduce((n, r) => n + r.cells[i].value, 0));
  if (other.some((v) => v > 0)) {
    rows.push({ name: "Other", cells: other.map((v, i) => ({ value: Math.max(0, v), tone: BUCKETS[i].tone })) });
  }

  const over14 = totals[2];
  const allZero = totals.every((t) => t === 0);

  const notes = [];
  if (over14 > 0) {
    notes.push({ tone: "red", text: `${over14.toLocaleString("en-IN")} units on ground more than 14 days – escalate to SM immediately.` });
    notes.push({ tone: "gray", text: "Full ASIN list available on the IRT dashboard." });
  } else if (allZero) {
    notes.push({ tone: "green", text: "No ageing inventory. All clear." });
  }

  return {
    status: "send",
    messageType: MESSAGE_TYPE,
    store,
    caption: `${store} - IOL Ageing${over14 > 0 ? `: ${over14} units > 14 days` : ""}`,
    card: {
      kind: "iol",
      store,
      city: snap.city,
      title: `IOL Ageing Alert \u00b7 ${store}`,
      subtitle: subtitleLine(snap.city, nowMs),
      topNote: IOL_FOOTER,
      headers: ["Type", ...BUCKETS.map((b) => b.label)],
      rows,
      totals: totals.map((value, i) => ({ value, tone: BUCKETS[i].tone })),
      notes,
    },
  };
}
