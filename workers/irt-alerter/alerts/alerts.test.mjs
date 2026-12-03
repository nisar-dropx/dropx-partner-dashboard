import test from "node:test";
import assert from "node:assert/strict";
import { buildReconStatus } from "./recon-status.mjs";
import { buildActionNeeded } from "./action-needed.mjs";
import { buildIolAgeing } from "./iol-ageing.mjs";
import { buildStowPendency } from "./stow-pendency.mjs";
import { IST, iol, shipment, snapshot } from "../lib/fixtures.mjs";
import { subtitleLine } from "../lib/format.mjs";

const now = IST("2026-12-03T06:00:00");

test("recon status: always sends, even when everything is clean", () => {
  const snap = snapshot({ shipments: [shipment({ receivedOn: "2026-12-02T10:00:00" })] });
  const r = buildReconStatus(snap, { nowMs: now });
  assert.equal(r.status, "send");
  assert.equal(r.card.sections.length, 1); // no shipments today yet -> no "today so far" block
  assert.equal(r.card.sections[0].lines[0].kind, "green");
  assert.equal(r.card.footer, null);
});

test("recon status: lists non-clean statuses and adds today so far", () => {
  const snap = snapshot({
    shipments: [
      shipment({ receivedOn: "2026-12-02T10:00:00", status: "recon_reason", needsReason: true }),
      shipment({ receivedOn: "2026-12-02T11:00:00", status: "reconciled_shortage" }),
      shipment({ receivedOn: "2026-12-03T01:00:00" }),
    ],
  });
  const r = buildReconStatus(snap, { nowMs: now });
  assert.equal(r.card.sections.length, 2);
  const kinds = r.card.sections[0].lines.map((l) => l.kind);
  assert.deepEqual(kinds, ["amber", "red"]);
  assert.ok(r.card.footer);
});

test("recon status: yesterday missing -> retry, never a false all-clean", () => {
  const snap = snapshot({ shipments: [], days: ["2026-12-03"], errors: { shipments: "timeout" } });
  assert.equal(buildReconStatus(snap, { nowMs: now }).status, "retry");
});

test("action needed: skipped with no pending ACKs", () => {
  assert.equal(buildActionNeeded(snapshot(), { nowMs: now }).status, "skip");
});

test("action needed: retry when alerts could not be fetched", () => {
  assert.equal(buildActionNeeded(snapshot({ alerts: null }), { nowMs: now }).status, "retry");
});

test("action needed: sends with shortage and damage rows", () => {
  const snap = snapshot({
    alerts: { dMinus1: null, pendingAcks: { dmg: 1, short: 6, iog: 0, total: 7 }, items: [] },
    shipments: [shipment({ receivedOn: "2026-12-02T10:00:00", status: "need_ack" })],
  });
  const r = buildActionNeeded(snap, { nowMs: now });
  assert.equal(r.status, "send");
  assert.deepEqual(r.card.ackRows.map((a) => a.kind), ["red", "amber"]);
  assert.match(r.card.ackRows[0].title, /6 pending ACK/);
  assert.match(r.caption, /7 pending ACKs/);
});

test("IOL ageing: all clear note when there is nothing over 2 days", () => {
  const r = buildIolAgeing(snapshot(), { nowMs: now });
  assert.equal(r.status, "send");
  assert.equal(r.card.notes[0].text, "No ageing inventory. All clear.");
});

test("IOL ageing: >14d escalation, totals and an Other row when types do not add up", () => {
  const r = buildIolAgeing(
    snapshot({
      iol: iol({ "2-7 days": 10, "7-14 days": 5, "> 14 days": 244 }, { "BIN.IOL": { "2-7 days": 7, "> 14 days": 20 }, TransferTote: { "> 14 days": 144 } }),
    }),
    { nowMs: now },
  );
  assert.equal(r.card.totals[2].value, 244);
  assert.match(r.card.notes[0].text, /244 units on ground more than 14 days/);
  const other = r.card.rows.find((x) => x.name === "Other");
  assert.deepEqual(other.cells.map((c) => c.value), [3, 5, 80]);
});

test("IOL ageing: retry when IOL is missing", () => {
  assert.equal(buildIolAgeing(snapshot({ iol: null }), { nowMs: now }).status, "retry");
});

const stowNow = IST("2026-12-03T10:00:00");
const late = shipment({ refId: "HCI2_TCD4_aaaa1111", received: 800, stow: 700, receivedOn: "2026-12-03T04:30:00" }); // SLA 08:30, 90 min late

test("stow pendency: alerts a breached shipment, then not again once recorded", () => {
  const snap = snapshot({ shipments: [late] });
  const first = buildStowPendency(snap, { nowMs: stowNow, sent: () => false });
  assert.equal(first.status, "send");
  assert.deepEqual(first.refs, ["HCI2_TCD4_aaaa1111"]);
  assert.equal(first.card.groups[0].items[0].pending, 100);
  const second = buildStowPendency(snap, { nowMs: stowNow, sent: (r) => r === "HCI2_TCD4_aaaa1111" });
  assert.equal(second.status, "skip");
});

test("stow pendency: shipments that breached long ago are ignored (no flood on first run)", () => {
  const old = shipment({ refId: "old1", received: 800, stow: 700, receivedOn: "2026-12-03T00:30:00" });
  assert.equal(buildStowPendency(snapshot({ shipments: [old] }), { nowMs: stowNow, sent: () => false }).status, "skip");
  assert.equal(buildStowPendency(snapshot({ shipments: [old] }), { nowMs: stowNow, sent: () => false, maxLateMin: 0 }).status, "send");
});

test("stow pendency: stale-data guard suppresses when numbers have not moved", () => {
  const snap = snapshot({ shipments: [late] });
  const r = buildStowPendency(snap, { nowMs: stowNow, sent: () => false, watch: { changedAt: 0, staleMin: 300 }, staleAfterMin: 180 });
  assert.equal(r.status, "skip");
  assert.equal(r.suppressed, 1);
  assert.equal(buildStowPendency(snap, { nowMs: stowNow, sent: () => false, watch: { changedAt: 0, staleMin: 300 }, staleAfterMin: 0 }).status, "send");
});

test("stow pendency: cached yesterday shipment is watched too, and groups are Frozen then Dry", () => {
  const night = shipment({ refId: "HCI3_TCD4_night", fc: "HCI3", received: 100, stow: 50, receivedOn: "2026-12-02T23:00:00" });
  const r = buildStowPendency(snapshot({ shipments: [late] }), { nowMs: IST("2026-12-03T08:50:00"), sent: () => false, extraShipments: [night], maxLateMin: 0 });
  assert.equal(r.status, "send");
  assert.deepEqual(r.card.groups.map((g) => g.category), ["frozen", "dry"]);
});

test("stow pendency: caps a message at 5 shipments and reports the rest", () => {
  const many = Array.from({ length: 11 }, (_, i) => shipment({ refId: `r${i}`, received: 800, stow: 700, receivedOn: "2026-12-03T04:30:00" }));
  const r = buildStowPendency(snapshot({ shipments: many }), { nowMs: stowNow, sent: () => false });
  assert.equal(r.refs.length, 5);
  assert.equal(r.moreCount, 6);
});

test("stow pendency: shipments unavailable -> retry", () => {
  const snap = snapshot();
  delete snap.shipments;
  assert.equal(buildStowPendency(snap, { nowMs: stowNow, sent: () => false }).status, "retry");
});

test("action needed triggers on damage + shortage only, not on iog-only ACKs", () => {
  const iogOnly = snapshot({ alerts: { dMinus1: null, pendingAcks: { dmg: 0, short: 0, iog: 3, total: 3 }, items: [] } });
  assert.equal(buildActionNeeded(iogOnly, { nowMs: IST("2026-12-03T06:30:00") }).status, "skip");
});

test("subtitle omits an unknown city instead of showing an empty segment", () => {
  const s = subtitleLine(null, IST("2026-12-03T06:30:00"));
  assert.ok(!s.includes("\u00b7 \u00b7"));
  assert.ok(s.startsWith("Dark Store \u00b7 03 Dec 2026"));
});

test("stow clock 'data': a shipment that arrived just before the IRT cut-off is not breached yet", () => {
  const sh = shipment({ refId: "HHY7_TTG9_late0001", received: 1704, stow: 28, receivedOn: "2026-12-03T08:50:00" }); // SLA ~4h19m
  const snap = snapshot({ shipments: [sh], dataUntilMs: IST("2026-12-03T09:25:00"), dataRefreshedAtMs: IST("2026-12-03T13:38:00") });
  const now = IST("2026-12-03T16:03:00");
  assert.equal(buildStowPendency(snap, { nowMs: now, sent: () => false, clock: "data" }).status, "skip");
  // judged at the wall clock it would (wrongly) alert
  assert.equal(buildStowPendency(snap, { nowMs: now, sent: () => false, clock: "now" }).status, "send");
});

test("stow clock 'data': alerts once the refreshed data still shows pending units past the SLA, and says so", () => {
  const sh = shipment({ refId: "HHY7_TTG9_late0002", received: 1704, stow: 28, receivedOn: "2026-12-03T08:50:00" });
  const snap = snapshot({ shipments: [sh], dataUntilMs: IST("2026-12-03T14:00:00"), dataRefreshedAtMs: IST("2026-12-03T18:10:00") });
  const r = buildStowPendency(snap, { nowMs: IST("2026-12-03T18:15:00"), sent: () => false, clock: "data", maxLateMin: 0 });
  assert.equal(r.status, "send");
  assert.match(r.card.dataAsOf, /^02:00 PM IST \(IRT refreshed 06:10 PM\)/);
  assert.equal(r.card.groups[0].items[0].elapsed, "5h 10m");
});

test("stow clock 'data': missing data_until is a retry, never a silent all-clear", () => {
  const snap = snapshot({ shipments: [shipment()] });
  snap.dataUntilMs = null;
  assert.equal(buildStowPendency(snap, { nowMs: Date.now(), sent: () => false, clock: "data" }).status, "retry");
});
