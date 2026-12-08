/**
 * DropX IRT alerter - entry point (runs on the WorkSpaces VM via Task Scheduler every 5 minutes).
 *
 *   node irt-alerter.mjs --tick                    scheduler mode: does whatever is due right now (default)
 *   node irt-alerter.mjs --preview [--store X]     render every alert to out/*.png, send nothing
 *   node irt-alerter.mjs --job recon|action|iol|stow [--store X] [--group <jid>]
 *                                                  run one alert now (with --group: send ONLY to that test group)
 *   node irt-alerter.mjs --once [--dry-run] ...    scrape and print (no alerts)  [diagnostics]
 *
 * Nothing is sent to station groups unless IRT_MODE=live in .env. --har replays a captured HAR (offline, never sends).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GROUP_JID_RE, ROOT, envNum, loadEnv, loadStores } from "./lib/env.mjs";
import { buildCookieHeader, earliestExpiryMs, readIrtCookies } from "./lib/firefox-cookies.mjs";
import { GC_COOKIE_NAMES, GC_REQUIRED_COOKIES, gcApi, harGcFetcher, liveGcFetcher } from "./lib/gc-client.mjs";
import { harFetcher, IrtSessionError, liveFetcher } from "./lib/irt-client.mjs";
import { recordFreshness } from "./lib/freshness.mjs";
import { scrapeAll } from "./scraper.mjs";
import { runTick } from "./lib/runner.mjs";
import { acquireLock, loadState, releaseLock, saveState, STATE_DIR } from "./lib/state.mjs";
import { checkPolicy, recordSend, supabaseConfig } from "./lib/policy.mjs";
import { parseGroupMap, sendImage } from "./lib/sender.mjs";
import { clearWorkerUrlCache, resolveWhatsAppWorkerUrl } from "./lib/worker-url.mjs";
import { renderCardPng } from "./lib/render.mjs";
import { postSnapshots } from "./lib/portal.mjs";

loadEnv();

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const VALUE_FLAGS = ["--store", "--job", "--group", "--har", "--now", "--parts", "--days", "--json"];
const opt = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};

function die(msg) {
  console.error(`[irt] ${msg}`);
  process.exit(1);
}

// A value flag without a value must never fall through to a default (e.g. `--group` alone would otherwise
// run against the REAL station groups).
for (const f of VALUE_FLAGS) {
  const i = argv.indexOf(f);
  if (i >= 0 && (argv[i + 1] === undefined || argv[i + 1].startsWith("--"))) die(`${f} needs a value`);
}
if (opt("--job") && !["recon", "action", "iol", "stow"].includes(opt("--job"))) die("--job must be recon, action, iol or stow");
if (opt("--group") && !GROUP_JID_RE.test(opt("--group"))) die("--group must look like 120363429732355530@g.us");
if (process.env.TESTING_GROUP_JID && !GROUP_JID_RE.test(process.env.TESTING_GROUP_JID)) {
  die(`TESTING_GROUP_JID "${process.env.TESTING_GROUP_JID}" is not a WhatsApp group id (digits@g.us)`);
}

const dryRun = flag("--dry-run");
const harPath = opt("--har");
// --now fakes the clock: only allowed with a HAR replay, never against the live site / WhatsApp.
if (opt("--now") && !harPath) die("--now can only be used together with --har (offline replay)");
const nowMs = opt("--now") ? Date.parse(opt("--now")) : Date.now();
if (!Number.isFinite(nowMs)) die("--now must be an ISO timestamp, e.g. 2026-12-03T06:30:00+05:30");

const IRT_BASE = process.env.IRT_BASE || "https://amazonnow-ops.tez.amazon.dev";
const GC_BASE = process.env.GC_BASE || "https://grocerycentral.amazon.dev";
const HOST = new URL(IRT_BASE).host;
const GC_HOST = new URL(GC_BASE).host;
const WARN_HOURS = envNum("SESSION_WARN_HOURS", 24, { min: 1 });
const inboundCheckOn = envNum("STOW_INBOUND_CHECK", 1, { min: 0, max: 1 }) === 1;

function liveOpts() {
  return {
    timeoutMs: envNum("SCRAPE_TIMEOUT_MS", 120000, { min: 1000 }),
    retries: envNum("IRT_RETRIES", 2, { min: 0, max: 5 }),
    // A 504 comes back at 60s. Retrying after 2s hits the same gateway. Wait, then try again.
    retryDelaysMs: [envNum("IRT_RETRY_GAP_MS", 30000, { min: 0 }), envNum("IRT_RETRY_GAP_MS", 30000, { min: 0 })],
    maxConcurrent: envNum("IRT_MAX_CONCURRENT", 1, { min: 1, max: 10 }),
  };
}

function fmtIst(ms) {
  return new Date(ms + 330 * 60_000).toISOString().replace("T", " ").slice(0, 16) + " IST";
}

async function buildInboundApi() {
  if (!inboundCheckOn) return null;
  if (harPath && /grocerycentral/i.test(harPath)) return gcApi(harGcFetcher(harPath));
  if (harPath) return null; // IRT-only HAR replay: skip inbound cross-check

  if (process.env.GC_COOKIE_HEADER) {
    return gcApi(liveGcFetcher({ base: GC_BASE, cookieHeader: process.env.GC_COOKIE_HEADER, ...liveOpts() }));
  }

  const c = await readIrtCookies(GC_HOST, GC_COOKIE_NAMES, GC_REQUIRED_COOKIES);
  if (c.missingRequired.length) {
    console.warn(
      `[irt] inbound tranship check skipped — missing Firefox cookies for ${GC_HOST}: ${c.missingRequired.join(", ")}. ` +
        `Open ${GC_BASE}/ihm-transship-dashboards in Firefox once, then retry. Stow alerts will use IRT numbers only until then.`,
    );
    return null;
  }
  console.log(`[irt] grocery-central cookies from firefox: ${c.found.join(", ")}`);
  return gcApi(liveGcFetcher({ base: GC_BASE, cookieHeader: buildCookieHeader(c.cookies), ...liveOpts() }));
}

async function buildFetcher() {
  if (harPath) return { fetcher: harFetcher(harPath), session: null };

  if (process.env.IRT_COOKIE_HEADER) {
    return {
      fetcher: liveFetcher({ base: IRT_BASE, cookieHeader: process.env.IRT_COOKIE_HEADER, ...liveOpts() }),
      session: { source: "env", found: ["IRT_COOKIE_HEADER"], expiryMs: null },
    };
  }

  const c = await readIrtCookies(HOST);
  if (c.missingRequired.length) {
    throw new IrtSessionError(
      `Missing cookie(s) in Firefox: ${c.missingRequired.join(", ")}. ` +
        `Open ${IRT_BASE}/irt/my-stores in Firefox, finish the Amazon sign-in until stores load, then retry.`,
    );
  }
  return {
    fetcher: liveFetcher({ base: IRT_BASE, cookieHeader: buildCookieHeader(c.cookies), ...liveOpts() }),
    session: { source: "firefox", found: c.found, expiryMs: earliestExpiryMs(c.expiryMs), profile: c.profile },
  };
}

function reportSession(session) {
  if (!session) return;
  console.log(`[irt] cookies from ${session.source}: ${session.found.join(", ")}`);
  if (session.expiryMs) {
    const hoursLeft = (session.expiryMs - nowMs) / 3_600_000;
    console.log(`[irt] login cookies expire ${fmtIst(session.expiryMs)} (${hoursLeft.toFixed(1)}h left)`);
    if (hoursLeft <= WARN_HOURS) console.warn(`[irt] WARNING: Amazon login expires in ${hoursLeft.toFixed(1)}h - re-open IRT in Firefox and sign in again.`);
  }
}

function logFreshness(result, session, fetcher) {
  const f = result.freshness;
  console.log(
    `[irt] freshness: last_refreshed_at=${f.lastRefreshedAt ?? "n/a"} | data_until=${f.dataUntil ?? "n/a"} | iol_last_refresh=${f.iolLastRefresh ?? "n/a"}`,
  );
  if (f.shipmentsStowTotal !== undefined) {
    console.log(`[irt] shipments: latest arrival ${f.shipmentsLatestReceivedOn} | stowed total ${f.shipmentsStowTotal} | pending total ${f.shipmentsPendingTotal}`);
  }
  // Observational: logged even on dry runs, never from a HAR replay.
  const { changed } = recordFreshness(
    {
      observedAt: new Date(nowMs).toISOString(),
      ...f,
      cookieExpiry: session?.expiryMs ? new Date(session.expiryMs).toISOString() : null,
    },
    { dryRun: fetcher.kind === "har" },
  );
  if (changed && fetcher.kind !== "har") console.log("[irt] new refresh batch observed -> state/freshness.jsonl");
}

function logHttp(fetcher) {
  if (!fetcher.stats) return;
  const st = fetcher.stats();
  console.log(`[irt] http: ${st.calls} calls, ${st.failed} failed, ${st.retried} retried, ${(st.totalMs / 1000).toFixed(1)}s cumulative`);
  const shown = flag("--timing") ? st.all : st.slowest.slice(0, 3);
  for (const c of shown) console.log(`[irt]   slow: ${(c.ms / 1000).toFixed(1)}s x${c.attempts} ${c.ok ? "ok" : "FAILED"} ${c.path}`);
}

function selectedStores() {
  const storeArg = opt("--store");
  let stores = loadStores();
  if (storeArg) stores = stores.filter((s) => s.code === storeArg.toUpperCase());
  if (!stores.length) throw new Error("No stores selected (check --store / STORE_CODES / config/stores.json)");
  return stores;
}

// ------------------------------------------------------------------------------------------------ diagnostics

function printStore(s) {
  const lines = [`\n== ${s.store}${s.city ? ` (${s.city})` : ""} ==`];
  if (s.alerts) {
    const p = s.alerts.pendingAcks;
    lines.push(`  pending ACKs: dmg ${p.dmg} | short ${p.short} | total ${p.total}`);
  }
  if (s.shipmentCounts) {
    for (const [d, c] of Object.entries(s.shipmentCounts)) {
      lines.push(
        `  ${d}: ${c.total} shipments | clean ${c.clean} | need reason ${c.needReason} | recon (shortage) ${c.reconciledShortage}` +
          ` | need ACK ${c.needAck} | pending ${c.reconPending} | stale ${c.stale}`,
      );
    }
    const open = (s.shipments ?? []).filter((x) => x.pending > 0);
    for (const x of open) {
      const flags = [
        x.reconDone ? "irt-recon-done" : null,
        x.inboundStowComplete ? `inbound-${x.inboundStatus || "done"}` : null,
      ].filter(Boolean);
      lines.push(
        `  pending units: ${x.refId.slice(0, 13)}… ${x.fc} arrived ${x.receivedOn} received ${x.received} stowed ${x.stow} pending ${x.pending}` +
          (flags.length ? ` [${flags.join(", ")}]` : ""),
      );
    }
  }
  if (s.summary?.[0]) {
    const d = s.summary[0];
    lines.push(`  latest summary ${d.date}: received ${d.received} | stow ${d.stow} | dmg ${d.dmg} | short ${d.short}`);
  }
  if (s.iol) {
    const t = s.iol.rows.find((r) => r.name === "Grand Total")?.cells ?? {};
    lines.push(`  IOL: 2-7d ${t["2-7 days"] ?? "-"} | 7-14d ${t["7-14 days"] ?? "-"} | >14d ${t["> 14 days"] ?? "-"} (last_refresh ${s.iol.lastRefresh ?? "n/a"})`);
  }
  for (const [part, msg] of Object.entries(s.errors)) lines.push(`  ! ${part}: ${msg}`);
  console.log(lines.join("\n"));
}

async function diagnosticsRun() {
  const stores = selectedStores();
  const { fetcher, session } = await buildFetcher();
  reportSession(session);

  // The previous-day shipment call is the slowest one (40s+). --days today skips it for stow polling.
  const daysArg = (opt("--days") ?? "both").toLowerCase();
  if (!["both", "today", "yesterday"].includes(daysArg)) throw new Error("--days must be both, today or yesterday");
  const shipmentDays = daysArg === "both" ? ["yesterday", "today"] : [daysArg];

  const result = await scrapeAll({ fetcher, stores, nowMs, parts: opt("--parts") ?? "all", shipmentDays });
  logFreshness(result, session, fetcher);
  logHttp(fetcher);
  for (const [k, msg] of Object.entries(result.errors)) console.warn(`[irt] run-level error ${k}: ${msg}`);
  result.stores.forEach(printStore);

  const out = opt("--json");
  if (out) {
    writeFileSync(out, JSON.stringify(result, null, 2));
    console.log(`\n[irt] wrote ${out}`);
  }
  console.log("\n[irt] diagnostics: nothing was sent to WhatsApp or the portal.");
}

// ------------------------------------------------------------------------------------------------ alerting

async function tickRun() {
  const stores = selectedStores();
  const preview = flag("--preview");
  const testGroup = opt("--group") ?? "";
  const job = opt("--job") ?? null;
  const offline = Boolean(harPath);
  const envLive = String(process.env.IRT_MODE ?? "").toLowerCase() === "live";
  const live = envLive && !preview && !offline;

  const routed = process.env.TESTING_GROUP_JID;
  const mode = testGroup && !offline ? `TEST -> ${testGroup}` : live && routed ? `LIVE -> testing group ${routed} only` : live ? "LIVE" : preview ? "PREVIEW" : "SAFE (IRT_MODE is not 'live': rendering to out/, nothing is sent)";
  console.log(`[irt] ${fmtIst(nowMs)} | mode ${mode}${job ? ` | job ${job}` : ""} | stores ${stores.map((s) => s.code).join(",")}`);

  if (!offline && !acquireLock()) {
    console.log("[irt] another run is still in progress - skipping this tick");
    return 0;
  }

  const outDir = join(ROOT, "out");
  const sb = supabaseConfig(process.env);
  const stationMap = parseGroupMap(process.env.AMAZON_STATION_GROUP_JIDS);
  const state = loadState();
  let session = null;
  let fetcher = null;
  let exitCode = 0;

  try {
    // Build the fetcher lazily: a tick with nothing due must not touch Firefox or the network.
    const deps = {
      scrape: async ({ stores: s, parts, shipmentDays, shipmentDaysByStore }) => {
        ({ fetcher, session } = await buildFetcher());
        reportSession(session);
        const inboundApi = await buildInboundApi();
        const result = await scrapeAll({
          fetcher,
          stores: s,
          nowMs,
          parts,
          shipmentDays,
          shipmentDaysByStore,
          storeGapMs: envNum("STORE_GAP_MS", 30000, { min: 0 }),
          // Normal hours take 5-12 minutes. 0 turns the cap off.
          budgetMs: envNum("SCRAPE_BUDGET_MS", 20 * 60_000, { min: 0 }),
          inboundApi,
        });
        logFreshness(result, session, fetcher);
        logHttp(fetcher);
        for (const [k, msg] of Object.entries(result.errors)) console.warn(`[irt] run-level error ${k}: ${msg}`);
        const inboundSkipped = (result.stores ?? []).filter((st) => st.errors?.inbound).length;
        const inboundOk = (result.stores ?? []).filter((st) => st.inboundChecked).length;
        if (inboundApi) console.log(`[irt] inbound tranship: checked ${inboundOk} store(s)${inboundSkipped ? `, ${inboundSkipped} failed (fail-open)` : ""}`);
        return result;
      },
      render: renderCardPng,
      send: async ({ to, clientRef, png, caption }) => {
        const token = process.env.WHATSAPP_WORKER_TOKEN;
        let baseUrl = await resolveWhatsAppWorkerUrl();
        try {
          return await sendImage({ baseUrl, token, to, clientRef, png, caption });
        } catch (err) {
          // Stale host / mid-cutover: refresh portal + Render A/B and retry once with the same client_ref.
          const status = Number(String(err?.message ?? "").match(/\((\d{3})\)/)?.[1] || 0);
          if (![404, 502, 503, 504].includes(status) && !/fetch failed|network|timeout|abort/i.test(String(err?.message ?? ""))) {
            throw err;
          }
          clearWorkerUrlCache();
          const next = await resolveWhatsAppWorkerUrl({ forceRefresh: true });
          if (!next || next === baseUrl) throw err;
          console.warn(`[irt] WhatsApp retry via ${next} after ${err.message}`);
          return sendImage({ baseUrl: next, token, to, clientRef, png, caption });
        }
      },
      policy: (type, store, at) => checkPolicy(sb, type, store, at),
      recordSend: (args) => recordSend(sb, args),
      postPortal: async (result) => {
        if (dryRun || preview || offline || job || testGroup) return { ok: false, skipped: true };
        return postSnapshots({ baseUrl: process.env.PORTAL_URL, secret: process.env.IRT_WORKER_SECRET, stores: result.stores, scrapedAt: result.scrapedAt });
      },
      saveState,
      writePreview: (name, png) => {
        mkdirSync(outDir, { recursive: true });
        writeFileSync(join(outDir, name), png);
        console.log(`[irt]   preview -> out/${name}`);
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    };

    const result = await runTick({
      nowMs,
      stores,
      state,
      deps,
      opts: {
        live,
        preview,
        offline,
        job,
        testGroup: offline ? "" : testGroup,
        routeOverride: process.env.TESTING_GROUP_JID ?? "",
        stationMap,
        fallbackGroup: process.env.DARK_STORE_OPS_GROUP_JID ?? "",
        pollMinute: envNum("STOW_POLL_MINUTE", 50, { min: 0, max: 59 }),
        dailyRepeatIntervalMin: envNum("DAILY_REPEAT_INTERVAL_MIN", 120, { min: 0 }),
        dailyRepeatUntilMin: envNum("DAILY_REPEAT_UNTIL_MIN", 23 * 60, { min: 0, max: 24 * 60 }),
        dailyFirstMin: envNum("DAILY_FIRST_MIN", 6 * 60, { min: 0, max: 23 * 60 }),
        pullRetryGapMs: envNum("PULL_RETRY_GAP_MS", 30_000, { min: 0 }),
        pullMaxAttempts: envNum("PULL_MAX_ATTEMPTS", 3, { min: 1, max: 5 }),
        sendRetryGapMs: envNum("SEND_RETRY_GAP_MS", 30_000, { min: 0 }),
        sendMaxAttempts: envNum("SEND_MAX_ATTEMPTS", 2, { min: 1, max: 5 }),
        repeatPending: envNum("STOW_REPEAT", 1, { min: 0, max: 1 }) === 1,
        maxLateMin: envNum("STOW_MAX_LATE_MIN", 0, { min: 0 }),
        minPending: envNum("STOW_MIN_PENDING_UNITS", 1, { min: 1 }),
      },
    });
    if (result.failed.length) {
      console.warn(`[irt] ${result.failed.length} problem(s):\n  ${result.failed.join("\n  ")}`);
      exitCode = 1;
    }
    // Only update health.json on a real run; idle 5-min ticks must not wipe the last run's cookieExpiry or errors.
    if (result.ran) writeHealth({ ok: result.failed.length === 0, sent: result.sent.length, failed: result.failed, session });
  } catch (err) {
    if (err instanceof IrtSessionError) {
      console.error(`[irt] SESSION PROBLEM: ${err.message}`);
      writeHealth({ ok: false, sent: 0, failed: [`session: ${err.message}`], session });
      exitCode = 2;
    } else {
      writeHealth({ ok: false, sent: 0, failed: [`error: ${err?.message ?? err}`], session });
      throw err;
    }
  } finally {
    if (!offline) releaseLock();
  }
  return exitCode;
}

function writeHealth({ ok, sent, failed, session }) {
  if (harPath || flag("--preview") || opt("--job") || opt("--group")) return;
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(
    join(STATE_DIR, "health.json"),
    JSON.stringify({ at: new Date().toISOString(), ok, sent, failed, cookieExpiry: session?.expiryMs ? new Date(session.expiryMs).toISOString() : null }, null, 2),
  );
}

async function main() {
  if (flag("--once")) return diagnosticsRun().then(() => 0);
  return tickRun();
}

main()
  .then((code) => process.exit(code ?? 0))
  .catch((err) => {
    if (err instanceof IrtSessionError) {
      console.error(`[irt] SESSION PROBLEM: ${err.message}`);
      process.exit(2);
    }
    console.error("[irt] failed:", err);
    process.exit(1);
  });
