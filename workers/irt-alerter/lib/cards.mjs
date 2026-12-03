/**
 * satori element trees for the four WhatsApp cards. Layout follows designs/irt-reports.html
 * (360px bubble). No emoji (satori has no emoji font): status uses coloured dots / text.
 */

/** Stow needs a table row; the other cards are a strip of figures. Both stay phone-readable. */
export function cardWidth(card) {
  return card?.kind === "stow" ? 540 : 420;
}

const C = {
  text: "#111827",
  muted: "#6b7280",
  line: "#e5e7eb",
  dash: "#d1d5db",
  rowLine: "#f3f4f6",
  tone: {
    green: { fg: "#15803d", bg: "#f0fdf4", badge: "#dcfce7", dot: "#16a34a" },
    red: { fg: "#b91c1c", bg: "#fef2f2", badge: "#fee2e2", dot: "#dc2626" },
    amber: { fg: "#92400e", bg: "#fffbeb", badge: "#fef3c7", dot: "#d97706" },
    orange: { fg: "#c2410c", bg: "#fff7ed", badge: "#ffedd5", dot: "#ea580c" },
    blue: { fg: "#1e40af", bg: "#eff6ff", badge: "#dbeafe", dot: "#2563eb" },
    gray: { fg: "#4b5563", bg: "#f9fafb", badge: "#f3f4f6", dot: "#9ca3af" },
    neutral: { fg: "#111827", bg: "#f9fafb", badge: "#f3f4f6", dot: "#9ca3af" },
  },
};
const tone = (t) => C.tone[t] ?? C.tone.gray;

const box = (style, children) => ({
  type: "div",
  props: { style: { display: "flex", ...style }, children },
});
const text = (value, style = {}) => ({
  type: "div",
  props: { style: { display: "flex", fontSize: 12, color: C.text, lineHeight: 1.35, ...style }, children: String(value) },
});

const title = (t) =>
  box({ flexDirection: "column", paddingBottom: 4, marginBottom: 4, borderBottom: `1px solid ${C.line}` }, [
    text(t, { fontWeight: 700, fontSize: 14 }),
  ]);
const subtitle = (t) => text(t, { fontSize: 10, color: C.muted, marginBottom: 6 });
const divider = () => box({ height: 0, borderTop: `1.5px dashed ${C.dash}`, margin: "8px 0" }, []);
const sectionHead = (t) => text(t, { fontWeight: 700, fontSize: 11, color: C.muted, letterSpacing: 0.4, marginBottom: 4 });

const badge = (t, toneName) =>
  box(
    { backgroundColor: tone(toneName).badge, borderRadius: 999, padding: "1px 8px" },
    [text(t, { fontSize: 10.5, fontWeight: 700, color: tone(toneName).fg })],
  );

const row = ({ label, value, badge: b, valueColor }) =>
  box(
    { justifyContent: "space-between", alignItems: "center", padding: "3px 0", borderBottom: `1px solid ${C.rowLine}` },
    [
      text(label, { color: C.muted, fontSize: 11.5 }),
      box({ alignItems: "center", gap: 6 }, [
        text(value, { fontWeight: 700, fontSize: 12, color: valueColor ?? C.text }),
        ...(b ? [badge(b.text, b.tone)] : []),
      ]),
    ],
  );

const alertBox = (toneName, children) =>
  box(
    {
      alignItems: "flex-start",
      gap: 7,
      backgroundColor: tone(toneName).bg,
      border: `1px solid ${tone(toneName).badge}`,
      borderRadius: 7,
      padding: "6px 8px",
      marginBottom: 5,
    },
    [
      box({ width: 8, height: 8, borderRadius: 4, backgroundColor: tone(toneName).dot, marginTop: 4, flexShrink: 0 }, []),
      box({ flexDirection: "column", flex: 1 }, children),
    ],
  );

const noteBox = (toneName, t) =>
  box(
    { backgroundColor: tone(toneName).bg, border: `1px solid ${tone(toneName).badge}`, borderRadius: 7, padding: "6px 8px", marginBottom: 5 },
    [text(t, { fontSize: 11, color: tone(toneName).fg, lineHeight: 1.4 })],
  );

const footer = (t) => text(t, { fontSize: 9.5, color: C.muted, lineHeight: 1.35, marginTop: 4 });

/** One row of figures: label over the number, with an optional small note under it. */
function metricStrip(items) {
  return box({ justifyContent: "space-between", gap: 8, marginBottom: 2 }, items.map((it) =>
    box({ flexDirection: "column", flex: 1 }, [
      text(it.label, { fontSize: 9, fontWeight: 700, color: C.muted, letterSpacing: 0.3 }),
      text(it.value, { fontSize: 14, fontWeight: 700, color: it.color ?? C.text }),
      text(it.note || " ", { fontSize: 9, fontWeight: 700, color: it.noteColor ?? C.muted }),
    ]),
  ));
}

/** "2,454" + badge, or "14 (0.5%)" -> a number with the percentage underneath. */
function metricFromRow(r) {
  const pct = !r.badge && typeof r.value === "string" && r.value.includes(" (") ? r.value.slice(r.value.indexOf("(")) : "";
  return {
    label: r.label,
    value: r.badge || !pct ? r.value : r.value.slice(0, r.value.indexOf(" (")),
    note: r.badge ? r.badge.text : pct,
    noteColor: r.badge ? tone(r.badge.tone).fg : C.muted,
    color: r.valueColor,
  };
}

// ---------------------------------------------------------------- cards

function reconCard(d) {
  const body = [];
  d.sections.forEach((s, i) => {
    if (i > 0) body.push(divider());
    body.push(sectionHead(`${s.label.toUpperCase()} \u00b7 ${s.dateLabel}`));
    if (!s.rows[0].value || s.rows[0].value === "0") {
      body.push(text("No shipments received.", { color: C.muted, fontSize: 11, padding: "2px 0 6px" }));
    } else {
      body.push(metricStrip(s.rows.map(metricFromRow)));
    }
    s.lines.forEach((l) => body.push(text(l.text.split(" \u2013 ")[0], { fontSize: 10.5, fontWeight: 700, color: tone(l.kind).fg, marginBottom: 1 })));
  });
  if (d.footer) body.push(footer(d.footer));
  return [title(d.title), subtitle(d.subtitle), ...body];
}

function actionCard(d) {
  const body = [sectionHead("PENDING ACK")];
  body.push(metricStrip(d.ackRows.map((a) => ({
    label: a.kind === "red" ? "Shortage" : "Damage",
    value: (a.title.match(/(\d[\d,]*)/) ?? ["0"])[0],
    note: "high value",
    noteColor: tone(a.kind).fg,
    color: tone(a.kind).fg,
  }))));
  if (d.reconLines.length) {
    body.push(sectionHead(`RECON \u00b7 ${d.totalsDate}`));
    d.reconLines.forEach((l) => body.push(text(l.text.split(" \u2013 ")[0], { fontSize: 10.5, fontWeight: 700, color: tone(l.kind).fg, marginBottom: 1 })));
  }
  body.push(sectionHead(`YESTERDAY \u00b7 ${d.totalsDate}`));
  body.push(metricStrip(d.totals.map(metricFromRow)));
  body.push(footer(d.footer));
  return [title(d.title), subtitle(d.subtitle), ...body];
}

const COL_FIRST = 100;
const cellBox = (child, first) =>
  box(
    { ...(first ? { width: COL_FIRST } : { flex: 1 }), justifyContent: first ? "flex-start" : "flex-end", padding: "4px 2px" },
    [child],
  );

function iolValueNode(c) {
  if (c.value === 0) return text("0", { color: "#9ca3af", fontSize: 12 });
  const color = c.tone === "red" ? "#b91c1c" : c.tone === "orange" ? "#c2410c" : C.text;
  return text(c.value.toLocaleString("en-IN"), { color, fontWeight: 700, fontSize: 12 });
}

function iolCard(d) {
  const header = box({ borderBottom: `1.5px solid ${C.line}` }, d.headers.map((h, i) => cellBox(text(h, { fontSize: 10, fontWeight: 700, color: C.muted }), i === 0)));
  const rows = d.rows.map((r) =>
    box({ borderBottom: `1px solid ${C.rowLine}`, alignItems: "center" }, [
      cellBox(text(r.name, { fontSize: 11 }), true),
      ...r.cells.map((c) => cellBox(iolValueNode(c), false)),
    ]),
  );
  const totalRow = box({ backgroundColor: "#f9fafb", alignItems: "center" }, [
    cellBox(text("Total", { fontSize: 11, fontWeight: 700 }), true),
    ...d.totals.map((c) => cellBox(iolValueNode(c), false)),
  ]);
  return [
    title(d.title),
    subtitle(d.subtitle),
    box({ flexDirection: "column", marginBottom: 4 }, [header, ...rows, totalRow]),
    ...d.notes.map((n) => text(n.text, { fontSize: 10, fontWeight: 700, color: tone(n.tone).fg, marginTop: 2 })),
    footer(d.topNote),
  ];
}

const STOW_COLS = [
  { label: "Shipment", w: 118, align: "flex-start" },
  { label: "In", w: 64, align: "flex-start" },
  { label: "Recv", w: 52, align: "flex-end" },
  { label: "Stow", w: 52, align: "flex-end" },
  { label: "Pend", w: 46, align: "flex-end" },
  { label: "Over", w: 78, align: "flex-end" },
];

function stowCell(value, col, style) {
  return box({ width: col.w, flexShrink: 0, justifyContent: col.align, padding: "3px 4px" }, [text(value, { fontSize: 11, whiteSpace: "nowrap", ...style })]);
}

function stowTable(items) {
  const head = box({ borderBottom: `1.5px solid ${C.line}` }, STOW_COLS.map((c) => stowCell(c.label, c, { fontSize: 9, fontWeight: 700, color: C.muted })));
  const lines = items.map((it) => box({ borderBottom: `1px solid ${C.rowLine}`, alignItems: "center" }, [
    stowCell(it.ref, STOW_COLS[0], { fontWeight: 700, fontSize: 10 }),
    stowCell(String(it.arrived).replace(" IST", ""), STOW_COLS[1], { color: C.muted, fontSize: 10 }),
    stowCell(it.received.toLocaleString("en-IN"), STOW_COLS[2], {}),
    stowCell(it.stowed.toLocaleString("en-IN"), STOW_COLS[3], {}),
    stowCell(it.pending.toLocaleString("en-IN"), STOW_COLS[4], { fontWeight: 700, color: "#b91c1c" }),
    stowCell(it.status === "breached" ? `+${it.over}` : it.sla, STOW_COLS[5], { fontWeight: 700, color: it.status === "breached" ? "#b91c1c" : "#c2410c" }),
  ]));
  return box({ flexDirection: "column", marginBottom: 4 }, [head, ...lines]);
}

function stowCard(d) {
  const body = [];
  d.groups.forEach((g) => {
    body.push(sectionHead(g.label.toUpperCase()));
    body.push(stowTable(g.items));
  });
  if (d.moreCount > 0) body.push(text(`+ ${d.moreCount} more, in the next message.`, { fontSize: 10, color: C.muted }));
  if (d.dataAsOf) body.push(footer(`IRT numbers changed at ${d.dataAsOf} and still show these pending.`));
  return [title(d.title), subtitle(d.subtitle), ...body];
}

const KINDS = { recon: reconCard, action: actionCard, iol: iolCard, stow: stowCard };

/** @returns satori element for the whole bubble */
export function cardElement(card) {
  const build = KINDS[card.kind];
  if (!build) throw new Error(`unknown card kind: ${card.kind}`);
  return box(
    {
      width: cardWidth(card),
      flexDirection: "column",
      backgroundColor: "#ffffff",
      border: `1px solid ${C.line}`,
      borderRadius: 10,
      padding: "12px 14px 10px 14px",
      fontFamily: "Inter",
    },
    build(card),
  );
}
