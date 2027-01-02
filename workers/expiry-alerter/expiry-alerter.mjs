/**
 * DropX expiry-removed alerter. Runs on the WorkSpaces VM.
 *
 *   node expiry-alerter.mjs --preview [--store TNH1] [--har file.har]
 *   node expiry-alerter.mjs --job flash --store TFB7 --group <testing jid>
 *   node expiry-alerter.mjs --tick
 *
 * Station groups are used only when EXPIRY_MODE=live and TESTING_GROUP_JID is empty.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GROUP_JID_RE, ROOT, envNum, loadEnv, loadStores } from "./lib/env.mjs";
import { buildCookieHeader, readIrtCookies } from "./lib/firefox-cookies.mjs";
import { overdueExpiryRows, pageRows, istClock } from "./lib/filter.mjs";
import { fetchInventorySnapshot, GcSessionError, snapshotFromHar } from "./lib/gc-expiry.mjs";
import { renderExpiryPng } from "./lib/render.mjs";
import { parseGroupMap, resolveGroup, sendImage } from "./lib/sender.mjs";

loadEnv();

const GC_HOST = "grocerycentral.amazon.dev";
const GC_COOKIE_NAMES = ["__Host-mons-sid", "__Host-mons-ubid", "__Host-mons-st", "__Host-mselc", "__Host-mons-sidp"];
const GC_REQUIRED = ["__Host-mons-sid", "__Host-mons-ubid"];
const STATE_PATH = join(ROOT, "state", "sent-alerts.json");
const OUT_DIR = join(ROOT, "out");
const SLOTS = ["06:00", "07:00", "08:00", "09:00", "10:00"];

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};

function die(msg) {
  console.error(`[expiry] ${msg}`);
  process.exit(1);
}

if (opt("--group") && !GROUP_JID_RE.test(opt("--group"))) die("--group must look like 120363429732355530@g.us");
if (process.env.TESTING_GROUP_JID && !GROUP_JID_RE.test(process.env.TESTING_GROUP_JID)) {
  die(`TESTING_GROUP_JID "${process.env.TESTING_GROUP_JID}" is not a WhatsApp group id`);
}

function loadState() {
  if (!existsSync(STATE_PATH)) return { slots: {} };
  try {
    return JSON.parse(readFileSync(STATE_PATH, "utf8"));
  } catch {
    return { slots: {} };
  }
}
function saveState(state) {
  mkdirSync(join(ROOT, "state"), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function dueSlot(clock) {
  const label = `${String(clock.hour).padStart(2, "0")}:00`;
  if (!SLOTS.includes(label)) return null;
  if (clock.minute > 20) return null;
  return label;
}

async function cookieHeader() {
  if (process.env.GC_COOKIE_HEADER) return process.env.GC_COOKIE_HEADER;
  const c = await readIrtCookies(GC_HOST, GC_COOKIE_NAMES, GC_REQUIRED);
  if (c.missingRequired.length) {
    throw new GcSessionError(
      `Grocery Central cookies missing (${c.missingRequired.join(", ")}). Open https://grocerycentral.amazon.dev/ihm-inv-expiration-audit-dashboard/inventory-expiration-audit-main-page in Firefox and sign in.`,
    );
  }
  console.log("[expiry] grocery-central cookies from firefox");
  return buildCookieHeader(c.cookies);
}

function waUrls() {
  return [
    ...(String(process.env.WHATSAPP_WORKER_URLS || "").split(",").map((s) => s.trim()).filter(Boolean)),
    process.env.WHATSAPP_WORKER_URL,
    "https://dropx-report-bot.onrender.com",
    "https://dropx-report-bot-uald.onrender.com",
  ].map((u) => String(u || "").replace(/\/$/, "")).filter((u, i, arr) => u && arr.indexOf(u) === i);
}

async function sendPng({ to, clientRef, png, caption }) {
  const token = process.env.WHATSAPP_WORKER_TOKEN ?? "";
  let lastErr;
  for (const baseUrl of waUrls()) {
    try {
      return await sendImage({ baseUrl, token, to, clientRef, png, caption });
    } catch (err) {
      lastErr = err;
      if (err?.unconfirmed) throw err;
    }
  }
  throw lastErr ?? new Error("WhatsApp send failed");
}

async function loadItems(store, harPath, cookies) {
  if (harPath) {
    const items = snapshotFromHar(harPath, store);
    if (!items) throw new Error(`HAR has no getInventorySnapshot for ${store.code}`);
    return items;
  }
  return fetchInventorySnapshot({
    base: process.env.GC_BASE || "https://grocerycentral.amazon.dev",
    cookieHeader: cookies,
    store,
    timeoutMs: envNum("SCRAPE_TIMEOUT_MS", 60_000, { min: 5_000 }),
  });
}

async function processStore(store, { harPath, cookies, asOfMs, send, groupOverride, slot, previewOnly }) {
  const items = await loadItems(store, harPath, cookies);
  const rows = overdueExpiryRows(items, asOfMs);
  console.log(`[expiry] ${store.code}: ${items.length} in-stock rows, ${rows.length} still due`);
  mkdirSync(OUT_DIR, { recursive: true });
  if (!rows.length) return { store: store.code, due: 0, sent: 0 };

  const pages = pageRows(rows, 10);
  const clock = istClock(asOfMs);
  const asOfLabel = `${clock.date} ${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`;
  const stationMap = parseGroupMap(process.env.AMAZON_STATION_GROUP_JIDS);
  const testGroup = groupOverride || process.env.TESTING_GROUP_JID || "";
  // Live flashes go only to a mapped station war room. TNH1/TCB7 stay silent until JIDs exist.
  const routed = resolveGroup(store.code, {
    testGroup,
    stationMap,
    fallback: "",
  });

  let sent = 0;
  const maxPages = Math.min(pages.length, envNum("MAX_IMAGE_PAGES", 5, { min: 1, max: 20 }));
  for (let i = 0; i < maxPages; i++) {
    const page = pages[i];
    const from = i * 10 + 1;
    const to = i * 10 + page.length;
    const png = await renderExpiryPng(ROOT, {
      store: store.code,
      city: store.city,
      asOfLabel,
      page: i + 1,
      pageCount: pages.length,
      total: rows.length,
      rows: page,
      from,
      to,
    });
    const file = join(OUT_DIR, `${store.code}-expiry-${clock.date}-${slot || "preview"}-p${i + 1}.png`);
    writeFileSync(file, png);
    console.log(`[expiry] wrote ${file}`);
    if (!send || previewOnly) continue;
    if (!routed.to) {
      console.warn(`[expiry] ${store.code}: no WhatsApp group mapped, skip send`);
      continue;
    }
    const clientRef = `expiry-${store.code}-${clock.date}-${slot || "manual"}-p${i + 1}${groupOverride ? "-test" : ""}`;
    const shown = Math.min(rows.length, maxPages * 10);
    const more = rows.length > shown ? ` Showing ${shown} of ${rows.length}.` : "";
    const caption = `${store.code} expiry still on shelf: ${rows.length} row(s). Page ${i + 1}/${pages.length}.${more} Remove them from bins.`;
    await sendPng({ to: routed.to, clientRef, png, caption });
    sent += 1;
    console.log(`[expiry] sent ${store.code} page ${i + 1} -> ${routed.via}`);
  }
  return { store: store.code, due: rows.length, sent };
}

async function main() {
  const stores = loadStores().filter((s) => !opt("--store") || s.code === String(opt("--store")).toUpperCase());
  if (!stores.length) die("No stores selected");
  const harPath = opt("--har");
  const preview = flag("--preview") || (!flag("--tick") && !flag("--job") && !opt("--group"));
  const tick = flag("--tick");
  const job = flag("--job") || Boolean(opt("--group"));
  const live = String(process.env.EXPIRY_MODE || "").toLowerCase() === "live";
  const asOfMs = opt("--now") ? Date.parse(opt("--now")) : Date.now();
  const clock = istClock(asOfMs);
  const slot = tick ? dueSlot(clock) : "manual";

  if (tick && !slot) {
    console.log(`[expiry] tick ${clock.date} ${clock.hour}:${String(clock.minute).padStart(2, "0")} — nothing due`);
    return;
  }

  const persistState = tick && live && !opt("--group") && !harPath;
  const state = persistState ? loadState() : { slots: {} };
  const slotKey = `${clock.date}|${slot}`;
  if (persistState && state.slots[slotKey]?.done) {
    console.log(`[expiry] slot ${slotKey} already done`);
    return;
  }

  const send = Boolean(opt("--group")) || (live && !preview);
  if (job && !opt("--group") && !live) {
    console.log("[expiry] EXPIRY_MODE is not live — rendering only");
  }

  let cookies = null;
  if (!harPath) cookies = await cookieHeader();

  const results = [];
  for (const store of stores) {
    try {
      results.push(await processStore(store, {
        harPath,
        cookies,
        asOfMs,
        send,
        groupOverride: opt("--group") || "",
        slot,
        previewOnly: !send,
      }));
    } catch (err) {
      if (err instanceof GcSessionError) throw err;
      console.error(`[expiry] ${store.code} failed: ${err.message}`);
      results.push({ store: store.code, error: err.message });
    }
  }

  if (persistState && results.every((r) => !r.error)) {
    state.slots[slotKey] = { done: true, at: new Date().toISOString(), results };
    saveState(state);
  }
  console.log("[expiry] done", JSON.stringify(results));
}

main().catch((err) => {
  console.error(`[expiry] ${err.message}`);
  process.exit(err instanceof GcSessionError ? 2 : 1);
});
