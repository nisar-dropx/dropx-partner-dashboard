/** Expiration dashboard card, laid out like the Grocery Central EXPIRATION table. */

const C = {
  text: "#111827",
  muted: "#6b7280",
  line: "#e5e7eb",
  head: "#f3f4f6",
  warn: "#9a3412",
  bg: "#ffffff",
};

const box = (style, children) => ({ type: "div", props: { style: { display: "flex", ...style }, children } });
const text = (value, style = {}) => ({
  type: "div",
  props: {
    style: {
      display: "flex",
      fontSize: 11,
      color: C.text,
      lineHeight: 1.3,
      whiteSpace: "pre-wrap",
      ...style,
    },
    children: String(value ?? ""),
  },
});

const COLS = [
  { key: "bin", label: "Bin Name", w: 168 },
  { key: "product", label: "Product Name", w: 236 },
  { key: "container", label: "Container", w: 72 },
  { key: "expiration", label: "Expiration", w: 128 },
  { key: "shrink", label: "Shrink (GMT+5:30)", w: 128 },
  { key: "quantity", label: "Qty", w: 40 },
  { key: "unit", label: "Unit", w: 40 },
  { key: "asin", label: "ASIN", w: 90 },
  { key: "fnsku", label: "FNSKU", w: 90 },
  { key: "binAge", label: "Age", w: 36 },
];

export const CARD_WIDTH = COLS.reduce((s, c) => s + c.w, 0) + 24;

export function displayBin(bin) {
  return String(bin ?? "")
    .replace(/^TransferTote:/i, "TransferTote:\n")
    .replace(/^Bin:/i, "");
}

function cell(value, width, extra = {}) {
  return box(
    {
      width,
      flexShrink: 0,
      overflow: "hidden",
      padding: "6px 5px",
      borderBottom: `1px solid ${C.line}`,
    },
    [text(value, { width: width - 10, ...extra })],
  );
}

export function expiryCard({ store, city, asOfLabel, page, pageCount, total, rows, from, to }) {
  const header = box(
    { backgroundColor: C.head, borderBottom: `1px solid ${C.line}` },
    COLS.map((col) => cell(col.label, col.w, { fontWeight: 700, fontSize: 10, color: C.muted, whiteSpace: "nowrap" })),
  );
  const body = rows.map((row) =>
    box(
      { alignItems: "flex-start" },
      COLS.map((col) =>
        cell(col.key === "bin" ? displayBin(row.bin) : row[col.key], col.w, {
          fontSize: col.key === "product" || col.key === "bin" ? 10 : 10.5,
          fontWeight: col.key === "bin" || col.key === "quantity" ? 700 : 400,
        }),
      ),
    ),
  );
  return box(
    { flexDirection: "column", width: CARD_WIDTH, backgroundColor: C.bg, padding: 12 },
    [
      text("EXPIRATION", { fontWeight: 700, fontSize: 18, marginBottom: 2, whiteSpace: "nowrap" }),
      text(`${store} · ${city || ""} · items still on the shelf`.trim(), { fontSize: 12, color: C.warn, fontWeight: 700, whiteSpace: "nowrap" }),
      text(`Checked ${asOfLabel} IST · remove these rows, then the next flash stops`, { fontSize: 11, color: C.muted, marginBottom: 8 }),
      header,
      ...body,
      text(`${from}-${to} of ${total}  ·  page ${page} of ${pageCount}`, { fontSize: 11, color: C.muted, marginTop: 8 }),
    ],
  );
}
