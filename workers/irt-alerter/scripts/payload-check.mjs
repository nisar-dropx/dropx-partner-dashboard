// One-off contract check: build the dashboard payload from the HAR and run it through the portal's validator/merger.
//   node --experimental-strip-types scripts/payload-check.mjs
import { join } from "node:path";
import { ROOT, loadStores } from "../lib/env.mjs";
import { harFetcher } from "../lib/irt-client.mjs";
import { scrapeAll } from "../scraper.mjs";
import { toPortalPayload } from "../lib/portal.mjs";
import { mergeIrtSnapshot, summarizeIrtStore, validateIrtPayload } from "../../../src/lib/ops-pulse/irt-snapshot-core.ts";

const nowMs = Date.parse("2026-12-03T06:35:00+05:30");
const scrape = await scrapeAll({ fetcher: harFetcher(join(ROOT, "config", "irt.har")), stores: loadStores(), nowMs });
const payload = { scrapedAt: scrape.scrapedAt, stores: scrape.stores.map((s) => toPortalPayload(s, scrape.scrapedAt)) };
const json = JSON.stringify(payload);
const v = validateIrtPayload(JSON.parse(json));
console.log("payload bytes:", json.length, "| valid:", v.ok, v.ok ? "" : v.error);
for (const s of v.value.stores) {
  const merged = mergeIrtSnapshot(null, s.data, v.value.scrapedAt);
  console.log(s.storeCode, JSON.stringify(summarizeIrtStore(merged)));
}
