// Renders every alert from the HAR snapshot into out/*.png for visual review (no network, no WhatsApp).
//   node scripts/preview-har.mjs [--now 2026-12-03T06:30:00+05:30] [--stow-now 2026-12-03T10:00:00+05:30]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, loadStores } from "../lib/env.mjs";
import { harFetcher } from "../lib/irt-client.mjs";
import { scrapeAll } from "../scraper.mjs";
import { buildReconStatus } from "../alerts/recon-status.mjs";
import { buildActionNeeded } from "../alerts/action-needed.mjs";
import { buildIolAgeing } from "../alerts/iol-ageing.mjs";
import { buildStowPendency } from "../alerts/stow-pendency.mjs";
import { renderCardPng } from "../lib/render.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const nowMs = Date.parse(arg("now", "2026-12-03T06:30:00+05:30"));
const stowNow = Date.parse(arg("stow-now", "2026-12-03T10:00:00+05:30"));

const out = join(ROOT, "out");
mkdirSync(out, { recursive: true });
const scrape = await scrapeAll({ fetcher: harFetcher(join(ROOT, "config", "irt.har")), stores: loadStores(), nowMs });

for (const snap of scrape.stores) {
  const results = [
    ["recon", buildReconStatus(snap, { nowMs })],
    ["action", buildActionNeeded(snap, { nowMs })],
    ["iol", buildIolAgeing(snap, { nowMs })],
    ["stow", buildStowPendency(snap, { nowMs: stowNow, sent: () => false, watch: { changedAt: stowNow, prevSeenAt: Number.MAX_SAFE_INTEGER, staleMin: 0 } })],
  ];
  for (const [name, r] of results) {
    if (r.status !== "send") {
      console.log(`${snap.store} ${name}: ${r.status} - ${r.reason}`);
      continue;
    }
    const png = await renderCardPng(r.card);
    const file = join(out, `${snap.store}-${name}.png`);
    writeFileSync(file, png);
    console.log(`${snap.store} ${name}: ${file} (${png.length} bytes)`);
  }
}
