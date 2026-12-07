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
import { attachInboundStatus } from "./lib/inbound-tranship.mjs";
import { addDays, istDate, summarizeShipments, toShipment } from "./lib/model.mjs";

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

export const BUDGET_SKIP_REASON = "not fetched: run time budget reached";

/**
 * A store that was not fetched at all. Every wanted part carries an error and no data, so no alert reads it as clean.
 * `parts` is empty on purpose: the dashboard stamps "updated at" only for parts a run actually fetched.
 */
export function skippedStoreSnapshot(store, { nowMs, parts, reason }) {
  const today = istDate(nowMs);
  return {
    store: store.code,
    city: store.city ?? null,
    istDate: today,
    yesterday: addDays(today, -1),
    parts: [],
    errors: Object.fromEntries(parts.map((p) => [p, reason])),
  };
}

export async function scrapeStore(api, store, { nowMs, parts, reconConfig, shipmentDays = BOTH_DAYS, inboundApi = null }) {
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
        // One day at a time. Two transshipments calls at once are what the IRT gateway cuts off at 60s.
        const dayResults = [];
        for (const date of shipmentDays.map((d) => (d === "today" ? today : yesterday))) {
          try {
            dayResults.push({ date, rows: await fetchShipmentDay(api, code, date) });
          } catch (err) {
            if (err instanceof IrtSessionError) throw err;
            dayResults.push({ date, error: String(err?.message ?? err) });
          }
        }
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

        // Cross-check Grocery Central inbound tranship: ARCHIVED / 100% complete = stow done.
        // Fail open — if GC is unreachable, IRT pending still drives the alert.
        if (inboundApi && store.gcStoreId) {
          try {
            const manifests = await inboundApi.transshipmentsV2(store.gcStoreId);
            attachInboundStatus(shipments, manifests);
            snap.inboundChecked = true;
          } catch (err) {
            if (err instanceof IrtSessionError) throw err;
            errors.inbound = String(err?.message ?? err);
            snap.inboundChecked = false;
          }
        }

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
export async function scrapeAll({
  fetcher,
  stores,
  nowMs = Date.now(),
  parts = ALL_PARTS,
  shipmentDays = BOTH_DAYS,
  // Optional per-store override: { TTG9: ["yesterday", "today"], TCD4: ["today"] }. Falls back to shipmentDays.
  shipmentDaysByStore = {},
  storeGapMs = 0,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // Wall-clock cap for the whole fetch (0 = none). When the IRT gateway is down every call burns its timeout and
  // retries, which stretched one run to ~40 minutes and would collide with the next hourly poll. Once the budget is
  // spent no NEW store is started and the extra pass is skipped; those stores carry an explicit error, so every
  // alert builder answers "retry" for them (never "all clean") and the next poll tries again.
  budgetMs = 0,
  clock = () => Date.now(),
  // Optional Grocery Central API (inbound tranship reconcile). Null = skip cross-check.
  inboundApi = null,
}) {
  const startedAt = clock();
  const overBudget = () => budgetMs > 0 && clock() - startedAt >= budgetMs;
  const daysFor = (store) => shipmentDaysByStore?.[store.code] ?? shipmentDays;
  const api = irtApi(fetcher);
  const wantParts = resolveParts(Array.isArray(parts) ? parts.join(",") : parts);
  const runErrors = {};

  // Run-level calls (cheap): freshness markers + recon threshold.
  const dataFreshness = await settle(runErrors, "dataFreshness", () => api.dataFreshness());
  const probe = stores[0]?.code;
  const stats = probe ? await settle(runErrors, "storeStats", () => api.storeStats(probe)) : null;

  // The recon threshold is read per store inside scrapeStore (the config endpoint is per site).
  const reconConfig = { threshold: 99 };

  // One store at a time, with a gap, so the shipment API is not hit by several stores at once.
  // A store whose shipment list failed (usually HTTP 504) is fetched once more after the others.
  // Nothing is returned until that retry finishes; the runner sends only from this result.
  const snapshots = new Array(stores.length);
  let budgetHit = false;
  for (let i = 0; i < stores.length; i++) {
    // The first store always runs, so a tiny budget can never produce an empty run.
    if (i > 0 && overBudget()) {
      budgetHit = true;
      snapshots[i] = skippedStoreSnapshot(stores[i], { nowMs, parts: wantParts, reason: BUDGET_SKIP_REASON });
      continue;
    }
    if (i > 0 && storeGapMs > 0) await sleep(storeGapMs);
    snapshots[i] = await scrapeStore(api, stores[i], {
      nowMs,
      parts: wantParts,
      reconConfig,
      shipmentDays: daysFor(stores[i]),
      inboundApi,
    });
  }
  if (wantParts.includes("shipments") && !budgetHit) {
    for (let i = 0; i < snapshots.length; i++) {
      if (!snapshots[i]?.errors?.shipments) continue;
      if (overBudget()) {
        budgetHit = true;
        break;
      }
      if (storeGapMs > 0) await sleep(storeGapMs);
      snapshots[i] = await scrapeStore(api, stores[i], {
        nowMs,
        parts: wantParts,
        reconConfig,
        shipmentDays: daysFor(stores[i]),
        inboundApi,
      });
    }
  }
  if (budgetHit) runErrors.budget = `fetch stopped after ${Math.round((clock() - startedAt) / 1000)}s (limit ${Math.round(budgetMs / 1000)}s); stores not fetched will be retried at the next poll`;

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
