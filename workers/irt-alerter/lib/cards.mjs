/**
 * satori element trees for the four WhatsApp cards. Layout follows designs/irt-reports.html
 * (360px bubble). No emoji (satori has no emoji font): status uses coloured dots / text.
 */

export const CARD_WIDTH = 360;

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
  box({ flexDirection: "column", paddingBottom: 6, marginBottom: 6, borderBottom: `1px solid ${C.line}` }, [
    text(t, { fontWeight: 700, fontSize: 14 }),
  ]);
const subtitle = (t) => text(t, { fontSize: 10.5, color: C.muted, marginBottom: 8 });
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

const footer = (t) => text(t, { fontSize: 10, color: C.muted, lineHeight: 1.4, marginTop: 4 });

// ---------------------------------------------------------------- cards

function reconCard(d) {
  const body = [];
  d.sections.forEach((s, i) => {
    if (i > 0) body.push(divider());
    body.push(sectionHead(`${s.label.toUpperCase()} \u00b7 ${s.dateLabel}`));
    if (!s.rows[0].value || s.rows[0].value === "0") {
      body.push(text("No shipments received.", { color: C.muted, fontSize: 11.5, padding: "3px 0" }));
    } else {
      s.rows.forEach((r) => body.push(row(r)));
    }
    if (s.lines.length) body.push(box({ flexDirection: "column", marginTop: 6 }, s.lines.map((l) => alertBox(l.kind, [text(l.text, { fontSize: 11, color: tone(l.kind).fg })]))));
  });
  if (d.footer) body.push(footer(d.footer));
  return [title(d.title), subtitle(d.subtitle), ...body];
}

function actionCard(d) {
  const body = [];
  d.ackRows.forEach((a) =>
    body.push(alertBox(a.kind, [text(a.title, { fontWeight: 700, fontSize: 12, color: tone(a.kind).fg }), text(a.desc, { fontSize: 10.5, color: C.muted })])),
  );
  if (d.reconLines.length) {
    body.push(divider());
    body.push(sectionHead(`RECON ISSUES \u00b7 ${d.totalsDate}`));
    d.reconLines.forEach((l) => body.push(alertBox(l.kind, [text(l.text, { fontSize: 11, color: tone(l.kind).fg })])));
  }
  body.push(divider());
  body.push(sectionHead(`YESTERDAY \u00b7 ${d.totalsDate}`));
  d.totals.forEach((r) => body.push(row(r)));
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
  const header = box({ borderBottom: `1.5px solid ${C.line}` }, d.headers.map((h, i) => cellBox(text(h, { fontSize: 10.5, fontWeight: 700, color: C.muted }), i === 0)));
  const rows = d.rows.map((r) =>
    box({ borderBottom: `1px solid ${C.rowLine}`, alignItems: "center" }, [
      cellBox(text(r.name, { fontSize: 11.5 }), true),
      ...r.cells.map((c) => cellBox(iolValueNode(c), false)),
    ]),
  );
  const totalRow = box({ backgroundColor: "#f9fafb", alignItems: "center", borderTop: `1.5px solid ${C.line}` }, [
    cellBox(text("Total", { fontSize: 11.5, fontWeight: 700 }), true),
    ...d.totals.map((c) => cellBox(iolValueNode(c), false)),
  ]);
  return [
    title(d.title),
    subtitle(d.subtitle),
    noteBox("amber", d.topNote),
    box({ flexDirection: "column", marginTop: 2, marginBottom: 6 }, [header, ...rows, totalRow]),
    ...d.notes.map((n) => noteBox(n.tone, n.text)),
  ];
}

function stowCard(d) {
  const body = [noteBox("amber", d.clockNote)];
  d.groups.forEach((g) => {
    body.push(sectionHead(g.label.toUpperCase()));
    g.items.forEach((it) => {
      const breached = it.status === "breached";
      body.push(
        box(
          { flexDirection: "column", backgroundColor: "#fafafa", border: `1px solid ${C.line}`, borderRadius: 7, padding: "6px 8px", marginBottom: 5 },
          [
            text(it.ref, { fontWeight: 700, fontSize: 11.5 }),
            text(`Arrived ${it.arrived}`, { fontSize: 10.5, color: C.muted, marginBottom: 3 }),
            row({ label: "Received", value: `${it.received.toLocaleString("en-IN")} units` }),
            row({ label: "Stowed", value: `${it.stowed.toLocaleString("en-IN")} units` }),
            row({ label: "Pending", value: `${it.pending.toLocaleString("en-IN")} units`, valueColor: "#b91c1c" }),
            row({ label: "Time elapsed", value: it.elapsed }),
            row({
              label: "SLA status",
              value: breached ? `BREACHED (SLA ${it.sla}, +${it.over})` : `At risk (SLA ${it.sla})`,
              valueColor: breached ? "#b91c1c" : "#c2410c",
            }),
          ],
        ),
      );
    });
  });
  if (d.moreCount > 0) body.push(text(`+ ${d.moreCount} more shipment${d.moreCount === 1 ? "" : "s"} past SLA, sent in the next message.`, { fontSize: 10.5, color: C.muted, marginBottom: 4 }));
  body.push(noteBox("red", d.escalate));
  if (d.dataAsOf) body.push(footer(`IRT stow numbers changed at ${d.dataAsOf} and still show these units pending.`));
  return [title(d.title), subtitle(d.subtitle), ...body];
}

const KINDS = { recon: reconCard, action: actionCard, iol: iolCard, stow: stowCard };

/** @returns satori element for the whole bubble */
export function cardElement(card) {
  const build = KINDS[card.kind];
  if (!build) throw new Error(`unknown card kind: ${card.kind}`);
  return box(
    {
      width: CARD_WIDTH,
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
