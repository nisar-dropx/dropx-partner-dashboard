import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./env.mjs";
import { harFetcher, irtApi } from "./irt-client.mjs";
import { scrapeAll, resolveParts } from "../scraper.mjs";

const HAR = join(ROOT, "config", "irt.har");

test("resolveParts maps jobs to the API calls they need", () => {
  assert.deepEqual(resolveParts("stow"), ["shipments"]);
  assert.deepEqual(resolveParts("iol"), ["iol"]);
  assert.deepEqual(resolveParts("action"), ["alerts", "summary", "shipments"]);
  assert.throws(() => resolveParts("bogus"));
});

// The HAR is gitignored (it holds session cookies), so this only runs where it is present.
test("HAR replay: scrape TCD4 and TTA5 like the 06:30 run", { skip: !existsSync(HAR) }, async () => {
  const fetcher = harFetcher(HAR);
  const res = await scrapeAll({
    fetcher,
    stores: [
      { code: "TCD4", city: "Chennai" },
      { code: "TTA5", city: "Hyderabad" },
    ],
    nowMs: Date.parse("2026-12-03T06:30:00+05:30"),
    parts: "all",
  });
  assert.equal(res.freshness.lastRefreshedAt, "2026-12-02T22:45:27.470023+05:30");
  const [tcd4, tta5] = res.stores;
  assert.deepEqual(tcd4.errors, {});
  assert.equal(tcd4.alerts.pendingAcks.short, 3);
  assert.equal(tta5.alerts.pendingAcks.total, 0);

  const day = tcd4.shipmentCounts["2026-12-02"];
  assert.equal(day.total, 5);
  assert.equal(day.needReason, 5);
  assert.equal(day.reconciledShortage, 3);
  assert.equal(day.reconPending, 2);
  assert.equal(tcd4.shipmentCounts["2026-12-03"].total, 0);

  const open = tcd4.shipments.filter((s) => s.pending > 0).map((s) => s.pending).sort((a, b) => a - b);
  assert.deepEqual(open, [70, 88]);

  const total = tta5.iol.rows.find((r) => r.name === "Grand Total").cells;
  assert.equal(total["> 14 days"], 76);
});

test("shipmentDays=['today'] skips the slow previous-day call", { skip: !existsSync(HAR) }, async () => {
  const inner = harFetcher(HAR);
  const seen = [];
  const fetcher = { kind: "har", getJson: (p) => (seen.push(p), inner.getJson(p)) };
  const res = await scrapeAll({
    fetcher,
    stores: [{ code: "TCD4" }],
    nowMs: Date.parse("2026-12-03T10:00:00+05:30"),
    parts: "stow",
    shipmentDays: ["today"],
  });
  const days = seen.filter((p) => p.includes("/transshipments?")).map((p) => new URL("https://x" + p).searchParams.get("date"));
  assert.deepEqual(days, ["2026-12-03"]);
  assert.deepEqual(Object.keys(res.stores[0].shipmentCounts), ["2026-12-03"]);
});

test("stores are fetched one at a time, and a failed shipment list is retried before the result is returned", async () => {
  const order = [];
  let failTcd4 = true;
  const fetcher = {
    kind: "live",
    async getJson(path) {
      if (path.includes("data-freshness")) return { data_until: "x" };
      if (path.includes("store-stats")) return { stats: { last_refreshed_at: "y" } };
      if (path.includes("transshipments")) {
        const site = new URL("https://x" + path).searchParams.get("site_id");
        order.push(site);
        if (site === "TCD4" && failTcd4) {
          failTcd4 = false;
          throw new Error("HTTP 504");
        }
        return { transshipments: [], pagination: { total_pages: 1 } };
      }
      if (path.includes("recon-ticket/config")) return { threshold: 99 };
      if (path.includes("recon-ticket")) return { records: {} };
      return {};
    },
  };
  const gaps = [];
  const res = await scrapeAll({
    fetcher,
    stores: [{ code: "TCD4" }, { code: "TTA5" }],
    nowMs: Date.parse("2026-12-04T09:00:00+05:30"),
    parts: "stow",
    shipmentDays: ["today"],
    storeGapMs: 30_000,
    sleep: async (ms) => gaps.push(ms),
  });
  assert.deepEqual(order, ["TCD4", "TTA5", "TCD4"]);
  assert.deepEqual(gaps, [30_000, 30_000]);
  assert.equal(res.stores[0].shipmentsComplete, true);
  assert.equal(res.stores[0].errors.shipments, undefined);
  assert.equal(res.stores[1].shipmentsComplete, true);
});

function slowGatewayFetcher(calls) {
  return {
    kind: "live",
    async getJson(path) {
      if (path.includes("data-freshness")) return { data_until: "x" };
      if (path.includes("store-stats")) return { stats: { last_refreshed_at: "y" } };
      if (path.includes("transshipments")) {
        calls.push(new URL("https://x" + path).searchParams.get("site_id"));
        throw new Error("HTTP 504");
      }
      return {};
    },
  };
}

test("run time budget: stores not started carry an error, are never read as clean, and the extra pass is skipped", async () => {
  const calls = [];
  let t = 0;
  const gaps = [];
  const res = await scrapeAll({
    fetcher: slowGatewayFetcher(calls),
    stores: [{ code: "TCD4" }, { code: "TTA5" }, { code: "TTB3" }, { code: "TCC3" }],
    nowMs: Date.parse("2026-12-04T10:50:00+05:30"),
    parts: "stow",
    shipmentDays: ["today"],
    storeGapMs: 30_000,
    sleep: async (ms) => {
      gaps.push(ms);
      t += ms;
    },
    // every store attempt "takes" 8 minutes of wall clock
    clock: () => t + calls.length * 8 * 60_000,
    budgetMs: 20 * 60_000,
  });
  // TCD4 (8m), TTA5 (16m) and TTB3 (started at ~16.5m) run; at >= 20 min TCC3 is skipped without any call
  assert.deepEqual(calls, ["TCD4", "TTA5", "TTB3"]);
  const skipped = res.stores.filter((s) => s.errors.shipments === "not fetched: run time budget reached");
  assert.deepEqual(skipped.map((s) => s.store), ["TCC3"]);
  for (const s of skipped) {
    assert.equal(s.shipments, undefined);
    assert.equal(s.shipmentsComplete, undefined);
    assert.deepEqual(s.parts, []);
  }
  assert.match(res.errors.budget, /fetch stopped after/);
  // no extra pass once the budget is spent
  assert.equal(calls.filter((c) => c === "TCD4").length, 1);
});

test("run time budget: off by default, and the first store always runs even with a tiny budget", async () => {
  const calls = [];
  const common = {
    stores: [{ code: "TCD4" }, { code: "TTA5" }],
    nowMs: Date.parse("2026-12-04T10:50:00+05:30"),
    parts: "stow",
    shipmentDays: ["today"],
  };
  await scrapeAll({ ...common, fetcher: slowGatewayFetcher(calls), clock: () => calls.length * 3_600_000 });
  // no budget: both stores plus the extra pass for both
  assert.deepEqual(calls, ["TCD4", "TTA5", "TCD4", "TTA5"]);

  calls.length = 0;
  const res = await scrapeAll({ ...common, fetcher: slowGatewayFetcher(calls), budgetMs: 1, clock: () => calls.length * 1000 });
  assert.deepEqual(calls, ["TCD4"]);
  assert.equal(res.stores[1].errors.shipments, "not fetched: run time budget reached");
  assert.equal(res.errors.budget !== undefined, true);
});

test("irtApi builds the endpoints seen in the HAR", async () => {
  const seen = [];
  const api = irtApi({ getJson: async (p) => (seen.push(p), {}) });
  await api.storeAlerts("TCD4");
  await api.transshipments("TCD4", "2026-12-02", 2);
  await api.iolPivot("TTA5");
  await api.reconConfig("TCD4");
  assert.deepEqual(seen, [
    "/irt/api/store-alerts/TCD4",
    "/irt/api/transshipments?site_id=TCD4&date=2026-12-02&page=2&page_size=50",
    "/irt/api/iol/pivot?level=site&scope=TTA5",
    "/irt/api/irt/recon-ticket/config?site=TCD4",
  ]);
});
