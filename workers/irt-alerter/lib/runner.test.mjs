import test from "node:test";
import assert from "node:assert/strict";
import { runTick } from "./runner.mjs";
import { emptyState } from "./state.mjs";
import { IST, shipment, snapshot } from "./fixtures.mjs";

const stores = [{ code: "TCD4", city: "Chennai" }];
const stationMap = { TCD4: "grp-tcd4@g.us" };

function harness({ snapFor, policy, sendError } = {}) {
  const calls = { scrape: [], sent: [], previews: [], recorded: [], saves: 0, portal: 0 };
  const deps = {
    scrape: async (a) => {
      calls.scrape.push(a);
      return { scrapedAt: "x", stores: a.stores.map((s) => snapFor(s)), freshness: {}, errors: {} };
    },
    render: async (card) => Buffer.from(`png:${card.kind}`),
    send: async (m) => {
      if (sendError) throw new Error(sendError);
      calls.sent.push(m);
      return {};
    },
    policy: async () => policy ?? { allowSend: true, reason: "Immediate", policyVersion: 3 },
    recordSend: async (a) => calls.recorded.push(a),
    postPortal: async () => {
      calls.portal++;
      return { ok: true };
    },
    saveState: () => {
      calls.saves++;
    },
    writePreview: (name) => calls.previews.push(name),
    sleep: async () => {},
  };
  return { deps, calls };
}

const clean = () =>
  snapshot({
    shipments: [shipment({ receivedOn: "2026-12-02T10:00:00" })],
    alerts: { dMinus1: null, pendingAcks: { dmg: 0, short: 2, iog: 0, total: 2 }, items: [] },
  });
const live = { live: true, stationMap, sendGapMs: 0 };

test("06:00 tick sends the recon alert once and marks it done", async () => {
  const { deps, calls } = harness({ snapFor: clean });
  const state = emptyState();
  const t = IST("2026-12-03T06:02:00");
  const r = await runTick({ nowMs: t, stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(r.sent, ["recon/TCD4"]);
  assert.equal(calls.sent[0].to, "grp-tcd4@g.us");
  assert.equal(calls.sent[0].clientRef, "irt-recon-TCD4-2026-12-03");
  assert.ok(state.jobsDone["2026-12-03|recon|TCD4"]);
  assert.equal(calls.recorded[0].messageType, "irt_recon_status");
  assert.equal(calls.recorded[0].policyVersion, 3);
  assert.equal(calls.portal, 1);

  // next tick 5 minutes later: recon is done and the poll is not due -> nothing happens, no scrape
  const r2 = await runTick({ nowMs: t + 5 * 60_000, stores, state, deps, opts: live, log: () => {} });
  assert.equal(r2.ran, false);
  assert.equal(calls.scrape.length, 1);
});

test("a failed send is not marked done and is retried only after the retry gap", async () => {
  const { deps } = harness({ snapFor: clean, sendError: "worker 503" });
  const state = emptyState();
  const t = IST("2026-12-03T06:02:00");
  const r = await runTick({ nowMs: t, stores, state, deps, opts: live, log: () => {} });
  assert.equal(r.sent.length, 0);
  assert.equal(r.failed.length, 1);
  assert.equal(state.jobsDone["2026-12-03|recon|TCD4"], undefined);
  assert.equal(state.jobAttempts["2026-12-03|recon|TCD4"].n, 1);

  const soon = await runTick({ nowMs: t + 5 * 60_000, stores, state, deps, opts: live, log: () => {} });
  assert.equal(soon.ran, false); // within the 10 min gap

  const { deps: ok, calls } = harness({ snapFor: clean });
  const later = await runTick({ nowMs: t + 11 * 60_000, stores, state, deps: ok, opts: live, log: () => {} });
  assert.deepEqual(later.sent, ["recon/TCD4"]);
  assert.equal(calls.sent.length, 1);
});

test("action job: skipped (and marked done) when there are no pending ACKs", async () => {
  const { deps, calls } = harness({ snapFor: () => snapshot({ shipments: [shipment({ receivedOn: "2026-12-02T10:00:00" })] }) });
  const state = emptyState();
  const r = await runTick({ nowMs: IST("2026-12-03T06:31:00"), stores, state, deps, opts: { ...live, job: "action" }, log: () => {} });
  assert.equal(calls.sent.length, 0);
  assert.equal(r.skipped.length, 1);
  assert.equal(state.jobsDone["2026-12-03|action|TCD4"].outcome, "skipped");
});

test("muted by policy: nothing is sent and the job is closed", async () => {
  const { deps, calls } = harness({ snapFor: clean, policy: { allowSend: false, reason: "Muted by policy", policyVersion: 1 } });
  const state = emptyState();
  await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores, state, deps, opts: live, log: () => {} });
  assert.equal(calls.sent.length, 0);
  assert.equal(state.jobsDone["2026-12-03|recon|TCD4"].outcome, "policy");
});

test("safe mode (not live): renders previews, sends nothing, writes no dedupe state", async () => {
  const { deps, calls } = harness({ snapFor: clean });
  const state = emptyState();
  await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores, state, deps, opts: { live: false, stationMap }, log: () => {} });
  assert.equal(calls.sent.length, 0);
  assert.deepEqual(calls.previews, ["TCD4-recon.png"]);
  assert.deepEqual(state.jobsDone, {});
});

test("--group test run sends to that group only and never writes dedupe state", async () => {
  const { deps, calls } = harness({ snapFor: clean });
  const state = emptyState();
  await runTick({ nowMs: IST("2026-12-03T12:00:00"), stores, state, deps, opts: { ...live, job: "recon", testGroup: "test@g.us" }, log: () => {} });
  assert.equal(calls.sent[0].to, "test@g.us");
  assert.deepEqual(state.jobsDone, {});
  assert.deepEqual(state.sent, {});
  assert.equal(calls.recorded.length, 0);
  assert.equal(calls.saves, 0);
});

test("a store without a group is reported as a failure, not silently skipped", async () => {
  const { deps } = harness({ snapFor: clean });
  const state = emptyState();
  const r = await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores, state, deps, opts: { ...live, stationMap: {} }, log: () => {} });
  assert.match(r.failed[0], /no WhatsApp group/);
});

const lateShipment = () => shipment({ refId: "HCI2_TCD4_aaaa1111", received: 800, stow: 700, receivedOn: "2026-12-03T04:30:00" });

test("stow pendency fires once per shipment across polls", async () => {
  const { deps, calls } = harness({ snapFor: () => snapshot({ shipments: [lateShipment()] }) });
  const state = emptyState();
  const t = IST("2026-12-03T10:00:00");
  const r1 = await runTick({ nowMs: t, stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(r1.sent, ["stow/TCD4 x1"]);
  assert.ok(state.sent["stow|HCI2_TCD4_aaaa1111"]);
  assert.equal(state.lastPollAt, t);

  const r2 = await runTick({ nowMs: t + 30 * 60_000, stores, state, deps, opts: live, log: () => {} });
  assert.equal(r2.sent.length, 0);
  assert.equal(calls.sent.length, 1);
});

test("poll scrapes today only once yesterday is cached, and keeps watching yesterday's open shipments", async () => {
  const night = shipment({ refId: "HCI2_TCD4_night000", received: 1000, stow: 900, receivedOn: "2026-12-02T23:30:00" }); // SLA 03:30
  const { deps, calls } = harness({
    snapFor: (s) => snapshot({ store: s.code, shipments: calls.scrape.at(-1).shipmentDays.length === 2 ? [night] : [] }),
  });
  const state = emptyState();
  await runTick({ nowMs: IST("2026-12-03T00:05:00"), stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(calls.scrape[0].shipmentDays, ["yesterday", "today"]);
  assert.equal(state.yesterdayCache.TCD4.shipments.length, 1);

  // 30 min later, before the 60 min refresh -> today only, cached shipment still evaluated at 03:45
  const r = await runTick({ nowMs: IST("2026-12-03T03:45:00"), stores, state: { ...state, yesterdayFetchedAt: IST("2026-12-03T03:20:00") }, deps, opts: live, log: () => {} });
  assert.deepEqual(calls.scrape.at(-1).shipmentDays, ["today"]);
  assert.deepEqual(r.sent, ["stow/TCD4 x1"]);
});

test("unknown --job is rejected", async () => {
  const { deps } = harness({ snapFor: clean });
  await assert.rejects(() => runTick({ nowMs: Date.now(), stores, state: emptyState(), deps, opts: { job: "nope" }, log: () => {} }), /unknown --job/);
});

test("many shipments past SLA are sent in several messages (5 each) and never repeated", async () => {
  const many = Array.from({ length: 7 }, (_, i) =>
    shipment({ refId: `HCI2_TCD4_many000${i}`, received: 800, stow: 700, receivedOn: "2026-12-03T04:30:00" }),
  );
  const { deps, calls } = harness({ snapFor: () => snapshot({ shipments: many }) });
  const state = emptyState();
  const t = IST("2026-12-03T10:00:00");
  const r = await runTick({ nowMs: t, stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(r.sent, ["stow/TCD4 x5", "stow/TCD4 x2"]);
  assert.equal(Object.keys(state.sent).filter((k) => k.startsWith("stow|")).length, 7);
  const r2 = await runTick({ nowMs: t + 30 * 60_000, stores, state, deps, opts: live, log: () => {} });
  assert.equal(r2.sent.length, 0);
  assert.equal(calls.sent.length, 2);
});

test("preview mode with many stow shipments does not loop forever or repeat shipments", async () => {
  const many = Array.from({ length: 7 }, (_, i) =>
    shipment({ refId: `HCI2_TCD4_prev000${i}`, received: 800, stow: 700, receivedOn: "2026-12-03T04:30:00" }),
  );
  const { deps, calls } = harness({ snapFor: () => snapshot({ shipments: many }) });
  await runTick({ nowMs: IST("2026-12-03T10:00:00"), stores, state: emptyState(), deps, opts: { live: false, stationMap }, log: () => {} });
  assert.equal(calls.sent.length, 0);
  assert.equal(calls.previews.filter((n) => n.includes("stow")).length, 2);
});

test("a render failure on one store does not stop the others and the job stays retryable", async () => {
  const two = [{ code: "TCD4", city: "Chennai" }, { code: "TTA5", city: "Chennai" }];
  const { deps, calls } = harness({ snapFor: (s) => ({ ...clean(), store: s.code }) });
  let n = 0;
  deps.render = async () => {
    if (n++ === 0) throw new Error("font missing");
    return Buffer.from("png");
  };
  const state = emptyState();
  const r = await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores: two, state, deps, opts: { ...live, stationMap: { TCD4: "a@g.us", TTA5: "b@g.us" } }, log: () => {} });
  assert.equal(calls.sent.length, 1);
  assert.equal(r.failed.length, 1);
  assert.equal(state.jobsDone["2026-12-03|recon|TCD4"], undefined);
});

test("TESTING_GROUP_JID routes every store to the testing group but still writes dedupe state", async () => {
  const { deps, calls } = harness({ snapFor: clean });
  const state = emptyState();
  const r = await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores, state, deps, opts: { ...live, stationMap: {}, routeOverride: "120363429732355530@g.us" }, log: () => {} });
  assert.deepEqual(r.sent, ["recon/TCD4"]);
  assert.equal(calls.sent[0].to, "120363429732355530@g.us");
  assert.ok(state.jobsDone["2026-12-03|recon|TCD4"]);
});

test("--group test sends use a fresh client_ref each time (the bot ignores repeated refs); live sends keep a stable one", async () => {
  const { deps, calls } = harness({ snapFor: clean });
  const t = IST("2026-12-03T12:00:00");
  const testOpts = { ...live, job: "recon", testGroup: "test@g.us" };
  await runTick({ nowMs: t, stores, state: emptyState(), deps, opts: testOpts, log: () => {} });
  await new Promise((r) => setTimeout(r, 5));
  await runTick({ nowMs: t, stores, state: emptyState(), deps, opts: testOpts, log: () => {} });
  assert.notEqual(calls.sent[0].clientRef, calls.sent[1].clientRef);
  assert.match(calls.sent[0].clientRef, /^[A-Za-z0-9_-]{8,64}$/);
  const real = harness({ snapFor: clean });
  await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores, state: emptyState(), deps: real.deps, opts: live, log: () => {} });
  assert.equal(real.calls.sent[0].clientRef, "irt-recon-TCD4-2026-12-03");
});
