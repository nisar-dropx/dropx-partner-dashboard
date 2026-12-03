import test from "node:test";
import assert from "node:assert/strict";
import { buildReconStatus } from "./recon-status.mjs";
import { buildActionNeeded } from "./action-needed.mjs";
import { buildIolAgeing } from "./iol-ageing.mjs";
import { buildStowPendency, confirmedAfterSla } from "./stow-pendency.mjs";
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

test("action needed triggers on damage + shortage only, not on iog-only ACKs", () => {
  const iogOnly = snapshot({ alerts: { dMinus1: null, pendingAcks: { dmg: 0, short: 0, iog: 3, total: 3 }, items: [] } });
  assert.equal(buildActionNeeded(iogOnly, { nowMs: IST("2026-12-03T06:30:00") }).status, "skip");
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

test("IOL ageing: a NaN / negative cell is treated as 0, not shown as NaN", () => {
  const r = buildIolAgeing(snapshot({ iol: iol({ "2-7 days": 0, "7-14 days": 0, "> 14 days": 0 }, { DMG001: { "> 14 days": "abc" } }) }), { nowMs: now });
  assert.equal(r.status, "send");
  assert.ok(!JSON.stringify(r.card).includes("NaN"));
});

const stowNow = IST("2026-12-03T10:07:00");
const late = shipment({ refId: "HCI2_TCD4_aaaa1111", received: 800, stow: 700, receivedOn: "2026-12-03T04:30:00" }); // SLA 08:30
// A watch whose numbers were first seen after every SLA in these tests (the "confirmed" case).
const CONFIRMED = { changedAt: IST("2026-12-03T09:05:00"), prevSeenAt: IST("2026-12-03T08:40:00"), staleMin: 0 };

test("stow pendency: alerts a confirmed breach, then not again once recorded", () => {
  const snap = snapshot({ shipments: [late] });
  const first = buildStowPendency(snap, { nowMs: stowNow, sent: () => false, watch: CONFIRMED });
  assert.equal(first.status, "send");
  assert.deepEqual(first.refs, ["HCI2_TCD4_aaaa1111"]);
  assert.equal(first.card.groups[0].items[0].pending, 100);
  assert.match(first.caption, /^TCD4\nStowing pendency:\n- 1 shipment past SLA, total quantity: 100\n- Worst: HCI2_TCD4_aaaa1111/);
  const second = buildStowPendency(snap, { nowMs: stowNow, sent: (r) => r === "HCI2_TCD4_aaaa1111", watch: CONFIRMED });
  assert.equal(second.status, "skip");
});

test("stow pendency: no IRT history yet -> waits, never alerts from a first reading", () => {
  const r = buildStowPendency(snapshot({ shipments: [late] }), { nowMs: stowNow, sent: () => false });
  assert.equal(r.status, "skip");
  assert.equal(r.waiting, 1);
  assert.match(r.reason, /no IRT history yet/);
});

test("stow pendency: numbers first seen BEFORE the SLA do not confirm the breach", () => {
  const watch = { changedAt: IST("2026-12-03T09:05:00"), prevSeenAt: IST("2026-12-03T08:10:00") }; // SLA is 08:30
  const r = buildStowPendency(snapshot({ shipments: [late] }), { nowMs: stowNow, sent: () => false, watch });
  assert.equal(r.status, "skip");
  assert.match(r.reason, /waiting for an IRT refresh published after their SLA time/);
});

test("stow pendency: a previous poll exactly at the SLA time is enough", () => {
  const watch = { changedAt: IST("2026-12-03T09:05:00"), prevSeenAt: IST("2026-12-03T08:30:00") };
  assert.equal(confirmedAfterSla({ shipment: late, slaMin: 240 }, watch), true);
  assert.equal(buildStowPendency(snapshot({ shipments: [late] }), { nowMs: stowNow, sent: () => false, watch }).status, "send");
});

test("stow pendency: shipments that breached long ago are ignored only when maxLateMin is set", () => {
  const old = shipment({ refId: "old1", received: 800, stow: 700, receivedOn: "2026-12-03T00:30:00" });
  const snap = snapshot({ shipments: [old] });
  assert.equal(buildStowPendency(snap, { nowMs: stowNow, sent: () => false, watch: CONFIRMED, maxLateMin: 180 }).status, "skip");
  assert.equal(buildStowPendency(snap, { nowMs: stowNow, sent: () => false, watch: CONFIRMED, maxLateMin: 0 }).status, "send");
});

test("stow pendency: cached yesterday shipment is watched too, and groups are Frozen then Dry", () => {
  const night = shipment({ refId: "HCI3_TCD4_night", fc: "HCI3", received: 100, stow: 50, receivedOn: "2026-12-02T23:00:00" });
  const r = buildStowPendency(snapshot({ shipments: [late] }), {
    nowMs: IST("2026-12-03T10:07:00"),
    sent: () => false,
    extraShipments: [night],
    watch: { changedAt: IST("2026-12-03T10:05:00"), prevSeenAt: IST("2026-12-03T09:05:00") },
  });
  assert.equal(r.status, "send");
  assert.deepEqual(r.card.groups.map((g) => g.category), ["frozen", "dry"]);
});

test("stow pendency: caps a message at 5 shipments and reports the rest", () => {
  const many = Array.from({ length: 11 }, (_, i) => shipment({ refId: `r${i}`, received: 800, stow: 700, receivedOn: "2026-12-03T04:30:00" }));
  const r = buildStowPendency(snapshot({ shipments: many }), { nowMs: stowNow, sent: () => false, watch: CONFIRMED });
  assert.equal(r.refs.length, 5);
  assert.equal(r.moreCount, 6);
});

test("stow pendency: the card says when the IRT numbers changed", () => {
  const r = buildStowPendency(snapshot({ shipments: [late] }), { nowMs: stowNow, sent: () => false, watch: CONFIRMED });
  assert.match(r.card.dataAsOf, /^09:05 AM IST$/);
});

test("stow pendency: shipments unavailable -> retry", () => {
  const snap = snapshot();
  delete snap.shipments;
  assert.equal(buildStowPendency(snap, { nowMs: stowNow, sent: () => false, watch: CONFIRMED }).status, "retry");
});

test("subtitle omits an unknown city instead of showing an empty segment", () => {
  const s = subtitleLine(null, IST("2026-12-03T06:30:00"));
  assert.ok(!s.includes("\u00b7 \u00b7"));
  assert.ok(s.startsWith("Dark Store \u00b7 03 Dec 2026"));
});
