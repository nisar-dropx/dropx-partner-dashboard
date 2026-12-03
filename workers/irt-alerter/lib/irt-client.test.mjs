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
