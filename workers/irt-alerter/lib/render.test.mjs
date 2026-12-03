import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildReconStatus } from "../alerts/recon-status.mjs";
import { buildActionNeeded } from "../alerts/action-needed.mjs";
import { buildIolAgeing } from "../alerts/iol-ageing.mjs";
import { buildStowPendency } from "../alerts/stow-pendency.mjs";
import { renderCardPng } from "./render.mjs";
import { IST, iol, shipment, snapshot } from "./fixtures.mjs";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const now = IST("2026-12-03T06:30:00");

const snap = snapshot({
  alerts: { dMinus1: null, pendingAcks: { dmg: 1, short: 2, iog: 0, total: 3 }, items: [] },
  shipments: [
    shipment({ receivedOn: "2026-12-02T10:00:00", status: "need_ack" }),
    shipment({ refId: "HCI3_TCD4_frozen01", fc: "HCI3", received: 200, stow: 100, receivedOn: "2026-12-03T01:00:00" }),
  ],
  iol: iol({ "2-7 days": 3, "7-14 days": 2, "> 14 days": 9 }, { "BIN.IOL": { "> 14 days": 9 } }),
});

test("every card kind renders to a PNG", async () => {
  const built = [
    buildReconStatus(snap, { nowMs: now }),
    buildActionNeeded(snap, { nowMs: now }),
    buildIolAgeing(snap, { nowMs: now }),
    buildStowPendency(snap, {
      nowMs: IST("2026-12-03T10:00:00"),
      sent: () => false,
      watch: { changedAt: IST("2026-12-03T09:05:00"), prevSeenAt: IST("2026-12-03T08:40:00") },
    }),
  ];
  for (const b of built) {
    assert.equal(b.status, "send", b.reason);
    const png = await renderCardPng(b.card);
    assert.deepEqual(png.subarray(0, 4), PNG, `${b.card.kind} is not a PNG`);
    assert.ok(png.length > 5_000);
  }
});

test("fonts are bundled", () => {
  for (const f of ["Inter-Regular.ttf", "Inter-Bold.ttf"]) {
    assert.ok(existsSync(fileURLToPath(new URL(`../fonts/${f}`, import.meta.url))));
  }
  assert.ok(readFileSync(fileURLToPath(new URL("../fonts/Inter-Bold.ttf", import.meta.url))).length > 100_000);
});
