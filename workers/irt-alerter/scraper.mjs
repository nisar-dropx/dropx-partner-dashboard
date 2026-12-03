/**
 * IRT scraper: pulls the JSON the IRT page itself uses (see lib/irt-client.mjs) and normalises it into
 * one snapshot per store. No HTML scraping.
 *
 * Which API calls run depends on the job (`parts`):
 *   alerts     -> store-alerts           (pending high-value ACKs)
 *   summary    -> store-summary          (per receive-date totals)
 *   shipments  -> transshipments (D-1 and today) + recon-ticket records/config -> per-shipment status
 *   iol        -> iol/pivot              (Inventory On Ground ageing)
 */
import { IrtSessionError, irtApi } from "./lib/irt-client.mjs";
import { addDays, istDate, parseIstTimestamp, summarizeShipments, toShipment } from "./lib/model.mjs";

export const ALL_PARTS = ["alerts", "summary", "shipments", "iol"];

/** Job -> parts. Alert 1 also shows non-clean recon counts, so it needs shipments too. */
export const JOB_PARTS = {
  recon: ["summary", "shipments"],
  action: ["alerts", "summary", "shipments"],
  iol: ["iol"],
  stow: ["shipments"],
  all: ALL_PARTS,
};

export function resolveParts(spec) {
  const out = new Set();
  for (const raw of String(spec || "all").split(",")) {
    const k = raw.trim();
    if (!k) continue;
    if (JOB_PARTS[k]) JOB_PARTS[k].forEach((p) => out.add(p));
    else if (ALL_PARTS.includes(k)) out.add(k);
    else throw new Error(`Unknown part "${k}". Use: ${[...Object.keys(JOB_PARTS), ...ALL_PARTS].join(", ")}`);
  }
  return ALL_PARTS.filter((p) => out.has(p));
}

async function settle(errors, part, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof IrtSessionError) throw err; // session problems abort the whole run
    errors[part] = String(err?.message ?? err);
    return null;
  }
}

async function fetchShipmentDay(api, code, date) {
  const rows = [];
  let page = 1;
  let totalPages = 1;
  do {
    const res = await api.transshipments(code, date, page, 50);
    rows.push(...(res.transshipments ?? []));
    totalPages = res.pagination?.total_pages ?? 1;
    page += 1;
  } while (page <= totalPages && page <= 10);
  return rows;
}

const BOTH_DAYS = ["yesterday", "today"];

export async function scrapeStore(api, store, { nowMs, parts, reconConfig, shipmentDays = BOTH_DAYS }) {
  const code = store.code;
  const today = istDate(nowMs);
  const yesterday = addDays(today, -1);
  const want = new Set(parts);
  const errors = {};
  const snap = {
    store: code,
    city: store.city ?? null,
    istDate: today,
    yesterday,
    parts: [...want],
    errors,
  };

  const tasks = [];

  if (want.has("alerts")) {
    tasks.push(
      settle(errors, "alerts", async () => {
        const a = await api.storeAlerts(code);
        snap.alerts = {
          dMinus1: a.d_minus_1 ?? null,
          pendingAcks: {
            dmg: a.pending_acks?.dmg ?? 0,
            short: a.pending_acks?.short ?? 0,
            iog: a.pending_acks?.iog ?? 0,
            total: a.pending_acks?.total ?? 0,
          },
          items: (a.alerts ?? []).map((x) => ({ type: x.type, severity: x.severity, title: x.title, desc: x.desc })),
        };
      }),
    );
  }

  if (want.has("summary")) {
    tasks.push(
      settle(errors, "summary", async () => {
        const s = await api.storeSummary(code);
        const floor = addDays(today, -7);
        snap.summary = (s.dates ?? [])
          .filter((d) => d.received_date >= floor)
          .map((d) => ({
            date: d.received_date,
            received: d.received_units ?? 0,
            stow: d.stow ?? 0,
            dmg: d.dmg ?? 0,
            short: d.short ?? 0,
            tsr: d.tsr ?? 0,
            overage: d.overage ?? 0,
            iog: d.iog ?? 0,
            shipments: d.transshipment_count ?? 0,
            reconciled: d.reconciled_count ?? 0,
            reconciledShortage: d.reconciled_shortage_count ?? 0,
            inProgress: d.in_progress_count ?? 0,
            overdue: d.overdue_count ?? 0,
            ackPending: d.ack_pending_count ?? 0,
          }));
      }),
    );
  }

  if (want.has("shipments")) {
    tasks.push(
      settle(errors, "shipments", async () => {
        // Each day is fetched independently so one slow/failed day does not discard the other.
        const dayResults = await Promise.all(
          shipmentDays.map((d) => (d === "today" ? today : yesterday)).map(async (date) => {
            try {
              return { date, rows: await fetchShipmentDay(api, code, date) };
            } catch (err) {
              if (err instanceof IrtSessionError) throw err;
              return { date, error: String(err?.message ?? err) };
            }
          }),
        );
        const failedDays = dayResults.filter((d) => d.error);
        const okDays = dayResults.filter((d) => !d.error);
        if (!okDays.length) throw new Error(failedDays.map((d) => `${d.date}: ${d.error}`).join(" | "));

        // Recon classification needs this store's recon records AND threshold. If either is missing the recon
        // counts would be wrong (every low-recon shipment would look like it "needs a reason"), so in that case
        // the shipments are kept (stow data is still right) but NO recon counts are published.
        let records = {};
        let threshold = reconConfig.threshold;
        let reconReliable = true;
        const [recRes, cfgRes] = await Promise.allSettled([api.reconRecords(code), api.reconConfig(code)]);
        for (const r of [recRes, cfgRes]) {
          if (r.status === "rejected" && r.reason instanceof IrtSessionError) throw r.reason;
        }
        if (recRes.status === "fulfilled") records = recRes.value?.records ?? {};
        else {
          reconReliable = false;
          failedDays.push({ date: "recon-records", error: String(recRes.reason?.message ?? recRes.reason) });
        }
        if (cfgRes.status === "fulfilled" && Number.isFinite(Number(cfgRes.value?.threshold))) threshold = Number(cfgRes.value.threshold);
        else {
          reconReliable = false;
          failedDays.push({ date: "recon-config", error: cfgRes.status === "rejected" ? String(cfgRes.reason?.message ?? cfgRes.reason) : "no threshold in response" });
        }

        const ctx = { threshold, records };
        const shipments = okDays.flatMap((d) => d.rows).map((r) => toShipment(r, ctx));
        snap.shipments = shipments;
        snap.reconThreshold = threshold;
        if (reconReliable) {
          snap.shipmentCounts = Object.fromEntries(
            okDays.map((d) => [d.date, summarizeShipments(shipments.filter((s) => s.receivedDate === d.date))]),
          );
        }
        // Consumers must not treat a partial result as "no shipments / all clean".
        snap.shipmentsComplete = failedDays.length === 0;
        if (failedDays.length) {
          errors.shipments = `partial: ${failedDays.map((d) => `${d.date}: ${d.error}`).join(" | ")}`;
        }
      }),
    );
  }

  if (want.has("iol")) {
    tasks.push(
      settle(errors, "iol", async () => {
        const p = await api.iolPivot(code);
        snap.iol = {
          lastRefresh: p.last_refresh || null,
          isLoading: Boolean(p.is_loading),
          cols: p.cols ?? [],
          rows: (p.rows ?? []).map((r) => ({ name: r.name, cells: r.cells ?? {} })),
        };
      }),
    );
  }

  await Promise.all(tasks);
  return snap;
}

/**
 * @param fetcher  liveFetcher() or harFetcher()
 * @returns {{scrapedAt: string, freshness: object, stores: object[]}}
 */
export async function scrapeAll({ fetcher, stores, nowMs = Date.now(), parts = ALL_PARTS, shipmentDays = BOTH_DAYS, storeConcurrency = 2 }) {
  const api = irtApi(fetcher);
  const wantParts = resolveParts(Array.isArray(parts) ? parts.join(",") : parts);
  const runErrors = {};

  // Run-level calls (cheap): freshness markers + recon threshold.
  const dataFreshness = await settle(runErrors, "dataFreshness", () => api.dataFreshness());
  const probe = stores[0]?.code;
  const stats = probe ? await settle(runErrors, "storeStats", () => api.storeStats(probe)) : null;

  // The recon threshold is read per store inside scrapeStore (the config endpoint is per site).
  const reconConfig = { threshold: 99 };

  // Stores run in a small pool (the fetcher additionally caps total concurrent HTTP calls).
  const snapshots = new Array(stores.length);
  let next = 0;
  const worker = async () => {
    while (next < stores.length) {
      const i = next++;
      snapshots[i] = await scrapeStore(api, stores[i], { nowMs, parts: wantParts, reconConfig, shipmentDays });
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, storeConcurrency), stores.length) }, worker));

  // The IRT numbers describe the world as of `data_until`, which trails the wall clock by hours (it is refreshed in
  // batches). Stow Pendency judges SLA breaches at that moment, not at "now" - otherwise a shipment that arrived
  // just before the data cut-off would look unstowed for the whole gap.
  const dataUntilMs = parseIstTimestamp(dataFreshness?.data_until);
  const refreshedMs = Date.parse(stats?.stats?.last_refreshed_at ?? "");
  for (const s of snapshots) {
    s.dataUntilMs = dataUntilMs;
    s.dataRefreshedAtMs = Number.isFinite(refreshedMs) ? refreshedMs : null;
  }

  const iolLastRefresh = snapshots.map((s) => s.iol?.lastRefresh).find(Boolean) ?? null;

  // Shipment-level fingerprint: the stow numbers Alert 2 relies on. Logging when these change shows how
  // often per-shipment stow data really updates (it can differ from the store-stats / summary batch).
  const allShipments = snapshots.flatMap((s) => s.shipments ?? []);
  const shipmentsFingerprint = allShipments.length
    ? {
        shipmentsLatestReceivedOn: allShipments.map((s) => s.receivedOn).filter(Boolean).sort().at(-1) ?? null,
        shipmentsStowTotal: allShipments.reduce((n, s) => n + s.stow, 0),
        shipmentsPendingTotal: allShipments.reduce((n, s) => n + s.pending, 0),
      }
    : {};
  return {
    scrapedAt: new Date(nowMs).toISOString(),
    source: fetcher.kind,
    parts: wantParts,
    freshness: {
      dataUntil: dataFreshness?.data_until ?? null,
      lastRefreshedAt: stats?.stats?.last_refreshed_at ?? null,
      iolLastRefresh,
      ...shipmentsFingerprint,
    },
    errors: runErrors,
    stores: snapshots,
  };
}
