import test from "node:test";
import assert from "node:assert/strict";
import { mergeScrapeResult, runTick, storeNeedsPullRetry } from "./runner.mjs";
import { emptyState } from "./state.mjs";
import { IST, shipment, snapshot } from "./fixtures.mjs";

const stores = [{ code: "TCD4", city: "Chennai" }];
const stationMap = { TCD4: "grp-tcd4@g.us" };

function harness({ snapFor, policy, sendError, failTimes = Infinity, scrapeFailTimes = 0 } = {}) {
  const calls = { scrape: [], sent: [], previews: [], recorded: [], saves: 0, portal: 0, sleeps: [], sendTries: 0 };
  let failsLeft = failTimes;
  let scrapeFailsLeft = scrapeFailTimes;
  const deps = {
    scrape: async (a) => {
      calls.scrape.push(a);
      const forceIncomplete = scrapeFailsLeft > 0;
      if (forceIncomplete) scrapeFailsLeft--;
      return {
        scrapedAt: "x",
        stores: a.stores.map((s) => {
          const snap = snapFor(s);
          if (!forceIncomplete) return snap;
          return {
            ...snap,
            shipmentsComplete: false,
            errors: { ...(snap.errors ?? {}), shipments: "HTTP 504" },
          };
        }),
        freshness: {},
        errors: {},
      };
    },
    render: async (card) => Buffer.from(`png:${card.kind}`),
    send: async (m) => {
      calls.sendTries++;
      if (sendError && failsLeft > 0) {
        failsLeft--;
        throw sendError instanceof Error ? sendError : new Error(sendError);
      }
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
    sleep: async (ms) => {
      calls.sleeps.push(ms);
    },
  };
  return { deps, calls };
}

const clean = () =>
  snapshot({
    shipments: [shipment({ receivedOn: "2026-12-02T10:00:00" })],
    alerts: { dMinus1: null, pendingAcks: { dmg: 0, short: 2, iog: 0, total: 2 }, items: [] },
  });
// Most unit tests isolate one morning job; production default is every 2h (see live2h).
const live = { live: true, stationMap, sendGapMs: 0, dailyRepeatIntervalMin: 0 };
const live2h = { live: true, stationMap, sendGapMs: 0, dailyRepeatIntervalMin: 120 };

// Stow rows for TCD4: an 800-unit Dry shipment that arrived 04:30, so its SLA is reached at 08:30.
const stowRow = (stow, refId = "HCI2_TCD4_aaaa1111") => shipment({ refId, received: 800, stow, receivedOn: "2026-12-03T04:30:00" });
const batch = (stow, prefix) => Array.from({ length: 7 }, (_, i) => stowRow(stow, `${prefix}${i}`));

test("06:00 tick sends the recon alert once and marks it done", async () => {
  const { deps, calls } = harness({ snapFor: clean });
  const state = emptyState();
  const t = IST("2026-12-03T06:02:00");
  const r = await runTick({ nowMs: t, stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(r.sent, ["recon/TCD4"]);
  assert.equal(calls.sent[0].to, "grp-tcd4@g.us");
  assert.equal(calls.sent[0].clientRef, "irt-recon-TCD4-2026-12-03-0600");
  assert.ok(state.jobsDone["2026-12-03|recon|TCD4|0600"]);
  assert.equal(calls.recorded[0].messageType, "irt_recon_status");
  assert.equal(calls.recorded[0].policyVersion, 3);
  assert.equal(calls.portal, 1);

  // 2 minutes later (before the 06:05 stow poll): recon is done and nothing is due -> nothing happens, no scrape
  const r2 = await runTick({ nowMs: t + 2 * 60_000, stores, state, deps, opts: live, log: () => {} });
  assert.equal(r2.ran, false);
  assert.equal(calls.scrape.length, 1);
});

test("2h repeat: 08:00 slot can send again after 06:00 is done", async () => {
  const { deps, calls } = harness({ snapFor: clean });
  const state = emptyState();
  const r1 = await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores, state, deps, opts: live2h, log: () => {} });
  assert.ok(r1.sent.includes("recon/TCD4"));
  assert.ok(r1.sent.includes("action/TCD4"));
  assert.ok(r1.sent.includes("iol/TCD4"));
  assert.ok(state.jobsDone["2026-12-03|recon|TCD4|0600"]);
  assert.equal(calls.sent.find((m) => m.clientRef.includes("recon")).clientRef, "irt-recon-TCD4-2026-12-03-0600");

  const r2 = await runTick({ nowMs: IST("2026-12-03T08:02:00"), stores, state, deps, opts: live2h, log: () => {} });
  assert.ok(r2.sent.includes("recon/TCD4"));
  assert.ok(state.jobsDone["2026-12-03|recon|TCD4|0800"]);
  const reconRefs = calls.sent.filter((m) => m.clientRef.includes("recon")).map((m) => m.clientRef);
  assert.deepEqual(reconRefs, ["irt-recon-TCD4-2026-12-03-0600", "irt-recon-TCD4-2026-12-03-0800"]);
});

test("storeNeedsPullRetry / mergeScrapeResult cover incomplete lists and store replacement", () => {
  assert.equal(storeNeedsPullRetry(undefined, ["shipments"]), true);
  assert.equal(storeNeedsPullRetry({ shipmentsComplete: false, errors: { shipments: "504" } }, ["shipments"]), true);
  assert.equal(storeNeedsPullRetry({ shipmentsComplete: true, errors: { iol: "x" } }, ["shipments", "iol"]), true);
  assert.equal(storeNeedsPullRetry({ shipmentsComplete: true, errors: {} }, ["shipments"]), false);
  const merged = mergeScrapeResult(
    { scrapedAt: "a", stores: [{ store: "TCD4", bad: 1 }, { store: "TTA5", ok: 1 }], errors: { budget: "old" } },
    { scrapedAt: "b", stores: [{ store: "TCD4", good: 1 }], errors: {} },
  );
  assert.equal(merged.scrapedAt, "b");
  assert.deepEqual(merged.stores.map((s) => s.store), ["TCD4", "TTA5"]);
  assert.equal(merged.stores[0].good, 1);
  assert.equal(merged.stores[1].ok, 1);
});

test("an incomplete pull is retried twice in-tick (30s gaps) then left for the next poll", async () => {
  const { deps, calls } = harness({ snapFor: clean, scrapeFailTimes: Infinity });
  const state = emptyState();
  const t = IST("2026-12-03T06:02:00");
  const logs = [];
  const r = await runTick({ nowMs: t, stores, state, deps, opts: live, log: (m) => logs.push(m) });
  assert.equal(r.sent.length, 0);
  assert.ok(r.failed.some((f) => /incomplete/.test(f)));
  assert.equal(calls.scrape.length, 3); // first pull + 2 retries of the failed store
  assert.equal(calls.scrape[1].stores.map((s) => s.code).join(","), "TCD4");
  assert.deepEqual(calls.sleeps.filter((ms) => ms === 30_000), [30_000, 30_000]);
  assert.ok(logs.some((m) => m.includes("giving up pull retries")));
  assert.equal(state.jobsDone["2026-12-03|recon|TCD4|0600"], undefined);
});

test("a pull that fails once then completes on retry sends the card and logs correctly", async () => {
  const { deps, calls } = harness({ snapFor: clean, scrapeFailTimes: 1 });
  const logs = [];
  const r = await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores, state: emptyState(), deps, opts: live, log: (m) => logs.push(m) });
  assert.deepEqual(r.sent, ["recon/TCD4"]);
  assert.equal(r.failed.length, 0);
  assert.equal(calls.scrape.length, 2);
  assert.deepEqual(calls.sleeps.filter((ms) => ms === 30_000), [30_000]);
  assert.ok(logs.some((m) => m.includes("store pull(s) incomplete") && m.includes("retry 2/3")));
  assert.equal(calls.recorded[0].messageType, "irt_recon_status");
});

test("a failed WhatsApp send gets one in-tick retry then is left for the next catch-up tick", async () => {
  const { deps, calls } = harness({ snapFor: clean, sendError: "worker 503" });
  const state = emptyState();
  const t = IST("2026-12-03T06:02:00");
  const logs = [];
  const r = await runTick({ nowMs: t, stores, state, deps, opts: live, log: (m) => logs.push(m) });
  assert.equal(r.sent.length, 0);
  assert.equal(r.failed.length, 1);
  assert.equal(state.jobsDone["2026-12-03|recon|TCD4|0600"], undefined);
  assert.equal(state.jobAttempts["2026-12-03|recon|TCD4|0600"].n, 1);
  assert.equal(calls.sendTries, 2); // first send + one retry
  assert.deepEqual(calls.sleeps.filter((ms) => ms === 30_000), [30_000]);
  assert.ok(logs.some((m) => m.includes("giving up after 2 send attempt(s)")));

  const soon = await runTick({ nowMs: t + 2 * 60_000, stores, state, deps, opts: live, log: () => {} });
  assert.equal(soon.ran, false); // within the 10 min retry gap, before the 06:05 poll

  const { deps: ok, calls: okCalls } = harness({ snapFor: clean });
  const later = await runTick({ nowMs: t + 11 * 60_000, stores, state, deps: ok, opts: live, log: () => {} });
  assert.deepEqual(later.sent, ["recon/TCD4"]);
  assert.equal(okCalls.sent.length, 1);
});

test("a send that fails once then succeeds on the single in-tick retry is marked sent", async () => {
  const { deps, calls } = harness({ snapFor: clean, sendError: "worker 503", failTimes: 1 });
  const state = emptyState();
  const logs = [];
  const r = await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores, state, deps, opts: live, log: (m) => logs.push(m) });
  assert.deepEqual(r.sent, ["recon/TCD4"]);
  assert.equal(r.failed.length, 0);
  assert.ok(state.jobsDone["2026-12-03|recon|TCD4|0600"]);
  assert.equal(calls.sendTries, 2);
  assert.deepEqual(calls.sleeps.filter((ms) => ms === 30_000), [30_000]);
  assert.ok(logs.some((m) => m.includes("retry 2/2")));
  assert.equal(calls.recorded[0].messageType, "irt_recon_status");
});

test("an unconfirmed send is labelled and gets only one more try, so the card cannot be posted three more times", async () => {
  const unconfirmed = Object.assign(new Error("WhatsApp send failed (504): did not confirm the message in the group"), { unconfirmed: true });
  const { deps } = harness({ snapFor: clean, sendError: unconfirmed });
  const state = emptyState();
  const key = "2026-12-03|recon|TCD4|0600";
  const t = IST("2026-12-03T06:02:00");

  const first = await runTick({ nowMs: t, stores, state, deps, opts: live, log: () => {} });
  assert.match(first.failed[0], /unconfirmed: it may already be in the group/);
  assert.deepEqual(state.jobAttempts[key], { n: 1, at: t, unconfirmed: true });

  const second = await runTick({ nowMs: t + 11 * 60_000, stores, state, deps, opts: live, log: () => {} });
  assert.equal(second.ran, true);
  assert.equal(state.jobAttempts[key].n, 2);

  // The cap is 2 (a plain failure would still have two tries left): nothing is due any more.
  const third = await runTick({ nowMs: t + 22 * 60_000, stores, state, deps, opts: live, log: () => {} });
  assert.equal(third.ran, false);
  assert.equal(state.jobsDone[key], undefined);
});

test("a plain failure keeps the full retry allowance (4 tries)", async () => {
  // No pending ACKs, so the 06:30 action job stays out of the way and only recon is retried.
  const noAcks = () => snapshot({ shipments: [shipment({ receivedOn: "2026-12-02T10:00:00" })] });
  const { deps } = harness({ snapFor: noAcks, sendError: "worker 503" });
  const state = emptyState();
  const key = "2026-12-03|recon|TCD4|0600";
  const t = IST("2026-12-03T06:02:00");
  await runTick({ nowMs: t, stores, state, deps, opts: live, log: () => {} });
  assert.equal(state.jobAttempts[key].unconfirmed, undefined);
  for (const mins of [11, 22, 33]) {
    const r = await runTick({ nowMs: t + mins * 60_000, stores, state, deps, opts: live, log: () => {} });
    assert.equal(r.ran, true, `attempt at +${mins} min`);
  }
  assert.equal(state.jobAttempts[key].n, 4);
  const fifth = await runTick({ nowMs: t + 44 * 60_000, stores, state, deps, opts: live, log: () => {} });
  assert.equal(fifth.ran, false);
});

test("action job: skipped (and marked done) when there are no pending ACKs", async () => {
  const { deps, calls } = harness({ snapFor: () => snapshot({ shipments: [shipment({ receivedOn: "2026-12-02T10:00:00" })] }) });
  const state = emptyState();
  const r = await runTick({ nowMs: IST("2026-12-03T06:31:00"), stores, state, deps, opts: { ...live, job: "action" }, log: () => {} });
  assert.equal(calls.sent.length, 0);
  assert.equal(r.skipped.length, 1);
  assert.equal(state.jobsDone["2026-12-03|action|TCD4|0630"].outcome, "skipped");
});

test("muted by policy: nothing is sent and the job is closed", async () => {
  const { deps, calls } = harness({ snapFor: clean, policy: { allowSend: false, reason: "Muted by policy", policyVersion: 1 } });
  const state = emptyState();
  await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores, state, deps, opts: live, log: () => {} });
  assert.equal(calls.sent.length, 0);
  assert.equal(state.jobsDone["2026-12-03|recon|TCD4|0600"].outcome, "policy");
});

test("safe mode (not live): renders previews, sends nothing, writes no dedupe state", async () => {
  const { deps, calls } = harness({ snapFor: clean });
  const state = emptyState();
  await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores, state, deps, opts: { live: false, stationMap, dailyRepeatIntervalMin: 0 }, log: () => {} });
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

test("an incomplete shipment fetch sends no stow card and does not move the watch", async () => {
  const { deps, calls } = harness({
    snapFor: () => ({ ...snapshot({ shipments: [stowRow(700)] }), shipmentsComplete: false, errors: { shipments: "HTTP 504" } }),
  });
  const state = emptyState();
  const r = await runTick({ nowMs: IST("2026-12-03T10:05:00"), stores, state, deps, opts: live, log: () => {} });
  assert.equal(calls.sent.length, 0);
  assert.match(r.failed[0], /incomplete/);
  assert.equal(state.stowWatch.TCD4, undefined);
});

test("stow pendency waits for an IRT refresh after the SLA, then lists it again every hour while pending", async () => {
  let rows = [stowRow(700)];
  const { deps, calls } = harness({ snapFor: () => snapshot({ shipments: rows }) });
  const state = emptyState();
  // SLA is 08:30. The 08:40 poll sees 100 pending, but no refresh has come since the breach -> nothing sent.
  const r1 = await runTick({ nowMs: IST("2026-12-03T08:40:00"), stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(r1.sent, []);
  // The refresh seen at the 10:05 poll still shows units pending (10 more stowed than before).
  rows = [stowRow(710)];
  const t = IST("2026-12-03T10:05:00");
  const r2 = await runTick({ nowMs: t, stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(r2.sent, ["stow/TCD4 x1"]);
  assert.ok(state.sent["stow|HCI2_TCD4_aaaa1111"]);
  assert.equal(state.lastPollAt, t);
  // Next hour: still pending and already posted -> it is listed again (same IRT numbers, no new batch needed).
  const r3 = await runTick({ nowMs: IST("2026-12-03T11:05:00"), stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(r3.sent, ["stow/TCD4 x1"]);
  assert.equal(calls.sent.length, 2);
  assert.notEqual(calls.sent[0].clientRef, calls.sent[1].clientRef); // a new hour is a new message for the bot
  // Once the units are stowed it drops out of the list.
  rows = [stowRow(800)];
  const r4 = await runTick({ nowMs: IST("2026-12-03T12:05:00"), stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(r4.sent, []);
  assert.equal(calls.sent.length, 2);
});

test("an already-posted shipment is listed again even when the IRT has not refreshed since", async () => {
  const { deps, calls } = harness({ snapFor: () => snapshot({ shipments: [stowRow(700)] }) });
  const state = emptyState();
  state.sent["stow|HCI2_TCD4_aaaa1111"] = { type: "irt_stow_pendency", store: "TCD4", at: IST("2026-12-03T09:00:00") };
  const r = await runTick({ nowMs: IST("2026-12-03T10:05:00"), stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(r.sent, ["stow/TCD4 x1"]);
  assert.match(calls.sent[0].caption, /1 shipment past SLA/);
});

test("STOW_REPEAT off: each shipment is posted only once", async () => {
  let rows = [stowRow(700)];
  const { deps, calls } = harness({ snapFor: () => snapshot({ shipments: rows }) });
  const state = emptyState();
  const once = { ...live, repeatPending: false };
  await runTick({ nowMs: IST("2026-12-03T08:40:00"), stores, state, deps, opts: once, log: () => {} });
  rows = [stowRow(710)];
  await runTick({ nowMs: IST("2026-12-03T10:05:00"), stores, state, deps, opts: once, log: () => {} });
  const r = await runTick({ nowMs: IST("2026-12-03T11:05:00"), stores, state, deps, opts: once, log: () => {} });
  assert.equal(r.sent.length, 0);
  assert.equal(calls.sent.length, 1);
});

test("a refresh published before the SLA does not confirm the breach", async () => {
  let rows = [stowRow(700)];
  const { deps, calls } = harness({ snapFor: () => snapshot({ shipments: rows }) });
  const state = emptyState();
  await runTick({ nowMs: IST("2026-12-03T08:10:00"), stores, state, deps, opts: live, log: () => {} });
  // Refresh first seen at 09:05, but the poll before it (08:10) was not yet past the 08:30 SLA -> wait.
  rows = [stowRow(705)];
  const r2 = await runTick({ nowMs: IST("2026-12-03T09:05:00"), stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(r2.sent, []);
  // Refresh first seen at 10:05: the 09:05 poll was already past the SLA -> confirmed.
  rows = [stowRow(710)];
  const r3 = await runTick({ nowMs: IST("2026-12-03T10:05:00"), stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(r3.sent, ["stow/TCD4 x1"]);
  assert.equal(calls.sent.length, 1);
});

test("many shipments past SLA are sent in several messages (5 each), none twice within one poll", async () => {
  let rows = batch(700, "HCI2_TCD4_many000");
  const { deps, calls } = harness({ snapFor: () => snapshot({ shipments: rows }) });
  const state = emptyState();
  await runTick({ nowMs: IST("2026-12-03T08:40:00"), stores, state, deps, opts: live, log: () => {} });
  rows = batch(705, "HCI2_TCD4_many000");
  const r = await runTick({ nowMs: IST("2026-12-03T10:05:00"), stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(r.sent, ["stow/TCD4 x5", "stow/TCD4 x2"]);
  assert.equal(Object.keys(state.sent).filter((k) => k.startsWith("stow|")).length, 7);
  const r2 = await runTick({ nowMs: IST("2026-12-03T11:05:00"), stores, state, deps, opts: live, log: () => {} });
  // The next hourly poll lists all 7 again (5 + 2), each shipment once per poll.
  assert.deepEqual(r2.sent, ["stow/TCD4 x5", "stow/TCD4 x2"]);
  assert.equal(calls.sent.length, 4);
});

test("preview shows stow cards from the saved watch, in pages, and never moves the watch", async () => {
  let rows = batch(700, "HCI2_TCD4_prev000");
  const { deps, calls } = harness({ snapFor: () => snapshot({ shipments: rows }) });
  const state = emptyState();
  await runTick({ nowMs: IST("2026-12-03T08:40:00"), stores, state, deps, opts: live, log: () => {} });
  const savedWatch = { ...state.stowWatch.TCD4 };
  rows = batch(705, "HCI2_TCD4_prev000");
  await runTick({ nowMs: IST("2026-12-03T10:05:00"), stores, state, deps, opts: { live: false, preview: true, stationMap }, log: () => {} });
  assert.equal(calls.sent.length, 0);
  assert.equal(calls.previews.filter((n) => n.includes("stow")).length, 2); // 5 + 2, and no endless loop
  assert.deepEqual(state.stowWatch.TCD4, savedWatch);
});

test("yesterday's open shipments are re-read on every poll, so their numbers are never hours old", async () => {
  // Received 12-02 23:30; SLA 03:30 on 12-03. Evening of 12-03 it is still partly stowed, then fully stowed.
  let stowed = 900;
  const night = () => shipment({ refId: "HCI2_TCD4_night000", received: 1000, stow: stowed, receivedOn: "2026-12-02T23:30:00" });
  const { deps, calls } = harness({
    snapFor: (s) => {
      const days = calls.scrape.at(-1).shipmentDaysByStore[s.code];
      return snapshot({ store: s.code, shipments: days.includes("yesterday") ? [night()] : [] });
    },
  });
  const state = emptyState();
  await runTick({ nowMs: IST("2026-12-03T00:05:00"), stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(calls.scrape[0].shipmentDays, ["yesterday", "today"]);
  assert.equal(state.yesterdayCache.TCD4.shipments[0].stow, 900);

  // 15:05 is long after the old 12:00 cut-off: yesterday is still fetched, and the cache takes the NEW numbers.
  stowed = 960;
  await runTick({ nowMs: IST("2026-12-03T15:05:00"), stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(calls.scrape.at(-1).shipmentDaysByStore, { TCD4: ["yesterday", "today"] });
  assert.equal(state.yesterdayCache.TCD4.shipments[0].stow, 960);

  // Fully stowed: it drops out of the cache and yesterday is no longer fetched for this store.
  stowed = 1000;
  await runTick({ nowMs: IST("2026-12-03T16:05:00"), stores, state, deps, opts: live, log: () => {} });
  assert.equal(state.yesterdayCache.TCD4.shipments.length, 0);
  await runTick({ nowMs: IST("2026-12-03T17:05:00"), stores, state, deps, opts: live, log: () => {} });
  assert.deepEqual(calls.scrape.at(-1).shipmentDaysByStore, { TCD4: ["today"] });
  assert.deepEqual(calls.scrape.at(-1).shipmentDays, ["today"]);
});

test("only stores with open yesterday shipments fetch yesterday; a failed read keeps the cache and the store is not alerted", async () => {
  const two = [{ code: "TCD4", city: "Chennai" }, { code: "TTA5", city: "Chennai" }];
  const open = shipment({ refId: "HCI2_TCD4_open0000", received: 1000, stow: 500, receivedOn: "2026-12-02T20:00:00" });
  let failTcd4 = false;
  const { deps, calls } = harness({
    snapFor: (s) => {
      const days = calls.scrape.at(-1).shipmentDaysByStore[s.code];
      if (s.code === "TCD4" && days.includes("yesterday")) {
        return failTcd4
          ? snapshot({ store: "TCD4", shipments: [open], shipmentsComplete: false, errors: { shipments: "partial: 2026-12-02: HTTP 504" } })
          : snapshot({ store: "TCD4", shipments: [open] });
      }
      return snapshot({ store: s.code, shipments: [] });
    },
  });
  const state = emptyState();
  await runTick({ nowMs: IST("2026-12-03T00:05:00"), stores: two, state, deps, opts: live, log: () => {} });
  assert.equal(state.yesterdayCache.TCD4.shipments.length, 1);
  assert.equal(state.yesterdayCache.TTA5.shipments.length, 0);

  await runTick({ nowMs: IST("2026-12-03T14:05:00"), stores: two, state, deps, opts: live, log: () => {} });
  assert.deepEqual(calls.scrape.at(-1).shipmentDaysByStore, { TCD4: ["yesterday", "today"], TTA5: ["today"] });
  assert.deepEqual(calls.scrape.at(-1).shipmentDays, ["yesterday", "today"]);

  // A failed yesterday read must not replace the cache, and that store sends no stow card from a half-loaded list.
  failTcd4 = true;
  const before = JSON.stringify(state.yesterdayCache.TCD4);
  const r2 = await runTick({ nowMs: IST("2026-12-03T15:05:00"), stores: two, state, deps, opts: live, log: () => {} });
  assert.equal(JSON.stringify(state.yesterdayCache.TCD4), before);
  assert.ok(r2.failed.some((f) => f.startsWith("stow/TCD4: shipment list incomplete")));
  assert.deepEqual(r2.sent.filter((x) => x.startsWith("stow/TCD4")), []);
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
  assert.equal(state.jobsDone["2026-12-03|recon|TCD4|0600"], undefined);
});

test("TESTING_GROUP_JID routes every store to the testing group but still writes dedupe state", async () => {
  const { deps, calls } = harness({ snapFor: clean });
  const state = emptyState();
  const r = await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores, state, deps, opts: { ...live, stationMap: {}, routeOverride: "120363429732355530@g.us" }, log: () => {} });
  assert.deepEqual(r.sent, ["recon/TCD4"]);
  assert.equal(calls.sent[0].to, "120363429732355530@g.us");
  assert.ok(state.jobsDone["2026-12-03|recon|TCD4|0600"]);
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
  assert.equal(real.calls.sent[0].clientRef, "irt-recon-TCD4-2026-12-03-0600");
});

test("catch-up stow poll at :02 and next scheduled poll at :50 use distinct client_refs", async () => {
  const { deps, calls } = harness({ snapFor: () => snapshot({ shipments: [stowRow(700)] }) });
  const state = emptyState();
  state.sent["stow|HCI2_TCD4_aaaa1111"] = { type: "irt_stow_pendency", store: "TCD4", at: IST("2026-12-03T09:00:00") };
  state.lastPollAt = IST("2026-12-03T09:50:00");
  // VM woke up late at 11:02 (catching up 10:50 slot), then runs on time at 11:50.
  await runTick({ nowMs: IST("2026-12-03T11:02:00"), stores, state, deps, opts: live, log: () => {} });
  await runTick({ nowMs: IST("2026-12-03T11:50:00"), stores, state, deps, opts: live, log: () => {} });
  assert.equal(calls.sent.length, 2);
  assert.notEqual(calls.sent[0].clientRef, calls.sent[1].clientRef);
});

test("portal snapshot skip reason is logged when portal env vars are missing", async () => {
  const { deps } = harness({ snapFor: clean });
  deps.postPortal = async () => ({ ok: false, skipped: true, reason: "PORTAL_URL / IRT_WORKER_SECRET not set" });
  const lines = [];
  await runTick({ nowMs: IST("2026-12-03T06:02:00"), stores, state: emptyState(), deps, opts: live, log: (m) => lines.push(m) });
  assert.ok(lines.some((l) => l.includes("portal snapshot skipped: PORTAL_URL / IRT_WORKER_SECRET not set")));
});

test("unknown --job is rejected", async () => {
  const { deps } = harness({ snapFor: clean });
  await assert.rejects(() => runTick({ nowMs: Date.now(), stores, state: emptyState(), deps, opts: { job: "nope" }, log: () => {} }), /unknown --job/);
});
