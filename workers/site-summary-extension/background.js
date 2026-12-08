// Background script — monitoring cycle with Start / Pause / Resume / Stop
// v1.4 — screenshot scaled to 900px via createImageBitmap (no DOM APIs in bg script),
//         cycleRunning reset on tab error, sendTest uses CONFIG.STATIONS[0]

"use strict";

// ── State ─────────────────────────────────────────────────────────────────────
let monitoring     = false;
let paused         = false;
let cycleTimer     = null;
let statusMsg      = "Stopped";
let lastCycleAt    = null;
let currentStation = null;
// station → timestamp of last sent alert
const cooldowns    = {};
// Log ring buffer
const log          = [];
function addLog(msg) {
  const ts = new Date().toLocaleTimeString("en-IN", { hour12: false });
  log.unshift(`[${ts}] ${msg}`);
  if (log.length > 80) log.pop();
}

// ── Config (config.js loaded before this in manifest) ─────────────────────────

function groupFor(stationCode) {
  if (CONFIG.TESTING_GROUP) return CONFIG.TESTING_GROUP;
  return CONFIG.STATION_GROUPS[stationCode] || "";
}

function switchWaitFor(stationCode) {
  return CONFIG.SWITCH_WAIT_OVERRIDES[stationCode] || CONFIG.SWITCH_WAIT_MS;
}

// ── Helpers ───────────────────────────────────────────────────────────────────
const sleep = ms => new Promise(r => setTimeout(r, ms));

function fmtClock(s) {
  if (s == null || s < 0) return "—";
  const sec = Math.round(s);
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

function cooldownMs() {
  return Math.max(1, Number(CONFIG.COOLDOWN_MINUTES) || 2) * 60_000;
}
function isOnCooldown(station) {
  const last = cooldowns[station] || 0;
  return Date.now() - last < cooldownMs();
}
function cooldownRemainingSec(station) {
  const last = cooldowns[station] || 0;
  return Math.max(0, Math.ceil((last + cooldownMs() - Date.now()) / 1000));
}
function markSent(station) { cooldowns[station] = Date.now(); }
function clearCooldowns() {
  for (const key of Object.keys(cooldowns)) delete cooldowns[key];
}

// ── Tab management ─────────────────────────────────────────────────────────────
async function getSiteSummaryTab() {
  const tabs = await browser.tabs.query({ url: "https://eu.store-management.f3.amazon.dev/*" });
  return tabs.length ? tabs[0] : null;
}

async function waitForTabLoad(tabId, timeoutMs = 20000) {
  return new Promise(resolve => {
    const done = () => { browser.tabs.onUpdated.removeListener(listener); resolve(); };
    const timer = setTimeout(done, timeoutMs);
    function listener(id, info) {
      if (id === tabId && info.status === "complete") { clearTimeout(timer); done(); }
    }
    browser.tabs.onUpdated.addListener(listener);
  });
}

async function ensureSiteSummaryTab() {
  let tab = await getSiteSummaryTab();
  if (!tab) {
    tab = await browser.tabs.create({ url: "https://eu.store-management.f3.amazon.dev/siteSummary", active: false });
    await waitForTabLoad(tab.id, 20000);
    // Extra buffer for content script injection + React hydration
    await sleep(5000);
  }
  return tab;
}

async function refreshSiteSummaryTab() {
  const tab = await getSiteSummaryTab();
  if (!tab) return { ok: false, reason: "no tab" };
  await browser.tabs.reload(tab.id);
  addLog("⟳ Page refreshed");
  return { ok: true };
}

// ── Tab messaging ──────────────────────────────────────────────────────────────
async function sendToTab(tabId, msg, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      return await browser.tabs.sendMessage(tabId, msg);
    } catch (e) {
      if (i === retries - 1) throw e;
      await sleep(1500);
    }
  }
}

// ── Image generation (OffscreenCanvas) — fallback when screenshot fails ───────
async function buildAlertImage(stationCode, breachingRows, thresholdS) {
  const W = 600, ROW_H = 42, HEADER_H = 52, BANNER_H = 44, TABLE_HEAD_H = 36, FOOTER_H = 32;
  const rows = breachingRows.slice(0, 8);
  const H = HEADER_H + BANNER_H + TABLE_HEAD_H + rows.length * ROW_H + FOOTER_H;

  const canvas = new OffscreenCanvas(W, H);
  const ctx    = canvas.getContext("2d");

  const RED   = "#dc2626", AMBER = "#d97706", DARK = "#1e293b";
  const LIGHT = "#f8fafc", BORDER = "#e5e7eb", TEXT = "#374151";
  const MUTED = "#6b7280", WHITE = "#ffffff";

  const nowIST = new Date(Date.now() + 5.5 * 3600 * 1000);
  const timeLabel  = `${String(nowIST.getUTCHours()).padStart(2,"0")}:${String(nowIST.getUTCMinutes()).padStart(2,"0")} IST`;
  const slaClock   = fmtClock(thresholdS);
  const worst      = rows.reduce((a, b) => (b.elapsedS ?? 0) > (a.elapsedS ?? 0) ? b : a, rows[0]);
  const worstClock = fmtClock(worst.elapsedS);

  let y = 0;

  // Header
  ctx.fillStyle = DARK; ctx.fillRect(0, y, W, HEADER_H);
  ctx.fillStyle = WHITE; ctx.font = "bold 20px Arial"; ctx.textBaseline = "middle";
  ctx.fillText(stationCode, 16, y + HEADER_H / 2);
  ctx.fillStyle = "#94a3b8"; ctx.font = "12px Arial"; ctx.textAlign = "right";
  ctx.fillText(timeLabel, W - 16, y + HEADER_H / 2);
  ctx.textAlign = "left"; y += HEADER_H;

  // Alert banner
  ctx.fillStyle = "#fef2f2"; ctx.fillRect(0, y, W, BANNER_H);
  ctx.fillStyle = RED; ctx.fillRect(0, y, 4, BANNER_H);
  ctx.font = "bold 13px Arial"; ctx.textBaseline = "middle"; ctx.fillStyle = RED;
  const bannerLeft1 = `⚠  ${rows.length} order${rows.length > 1 ? "s" : ""} pending acceptance`;
  ctx.fillText(bannerLeft1, 14, y + BANNER_H / 2);
  ctx.fillStyle = AMBER;
  const bx = 14 + ctx.measureText(bannerLeft1).width + 10;
  ctx.fillText(`Worst: ${worstClock}`, bx, y + BANNER_H / 2);
  y += BANNER_H;

  // Table header
  ctx.fillStyle = RED; ctx.fillRect(0, y, W, TABLE_HEAD_H);
  ctx.fillStyle = WHITE; ctx.font = "bold 12px Arial";
  ctx.fillText("OID",              10,  y + TABLE_HEAD_H / 2);
  ctx.fillText("Associate",        100, y + TABLE_HEAD_H / 2);
  ctx.fillText("Items",            268, y + TABLE_HEAD_H / 2);
  ctx.fillText("Acceptance / SLA", 326, y + TABLE_HEAD_H / 2);
  y += TABLE_HEAD_H;

  // Order rows
  ctx.font = "13px Arial";
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    ctx.fillStyle = i % 2 === 0 ? LIGHT : WHITE;
    ctx.fillRect(0, y, W, ROW_H);
    ctx.strokeStyle = BORDER; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, y + ROW_H); ctx.lineTo(W, y + ROW_H); ctx.stroke();
    ctx.textBaseline = "middle";

    ctx.fillStyle = TEXT;
    ctx.fillText(row.oid, 10, y + ROW_H / 2);

    ctx.fillStyle = MUTED;
    const assoc = row.associate.length > 18 ? row.associate.slice(0, 17) + "…" : row.associate;
    ctx.fillText(assoc, 100, y + ROW_H / 2);

    ctx.fillStyle = TEXT;
    ctx.fillText(String(row.items), 268, y + ROW_H / 2);

    ctx.font = "bold 13px Arial";
    ctx.fillStyle = row.red ? RED : "#16a34a";
    ctx.fillText(`${row.elapsedText || "—"} / ${row.slaText || slaClock}`, 326, y + ROW_H / 2);
    ctx.font = "13px Arial";
    y += ROW_H;
  }

  // Footer
  ctx.fillStyle = LIGHT; ctx.fillRect(0, y, W, FOOTER_H);
  ctx.strokeStyle = BORDER; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  ctx.fillStyle = MUTED; ctx.font = "11px Arial"; ctx.textBaseline = "middle";
  ctx.fillText("Site Summary Monitor · DropX OpsPulse", 14, y + FOOTER_H / 2);

  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
}

// ── Screenshot capture ─────────────────────────────────────────────────────────
// Tab must already be active and in foreground when called.
// windowId is passed to captureVisibleTab so it works even if tab is in a non-current window.
async function captureTabScreenshot(tabId) {
  const tabInfo = await browser.tabs.get(tabId).catch(() => null);
  const windowId = tabInfo?.windowId ?? null;
  // JPEG (not PNG): old monitor used 1400px PNG and was sharp, but uploads often
  // stalled on Render. Stay JPEG for reliable WhatsApp CDN upload, at higher
  // width/quality now that Baileys 7 delivers war-room media again.
  const dataUrl = await browser.tabs.captureVisibleTab(windowId, { format: "jpeg", quality: 92 });

  // Use createImageBitmap + OffscreenCanvas — Image/FileReader are unavailable in MV3 workers.
  // ~1200px @ 0.82 keeps table text readable on phones without returning to 0.5–1MB PNGs.
  const TARGET_W = 1200;
  const resp = await fetch(dataUrl);
  const srcBlob = await resp.blob();
  const bitmap = await createImageBitmap(srcBlob);
  const scale = Math.min(1, TARGET_W / bitmap.width);
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const outBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.82 });
  const arrayBuf = await outBlob.arrayBuffer();
  const bytes = new Uint8Array(arrayBuf);
  let binary = "";
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + CHUNK, bytes.length)));
  }
  return btoa(binary);
}

// ── WhatsApp send ──────────────────────────────────────────────────────────────
// The Report Bot worker moves between Render A / Render B (see docs/render-failover.md).
// Ask the portal for the live URL + ordered fallbacks (cached 5 minutes). Static
// CONFIG.WA_URLS is only used when the portal cannot be reached.
let waUrlCache = { urls: null, at: 0 };

function normalizeBaseUrl(url) {
  return typeof url === "string" ? url.trim().replace(/\/+$/, "") : "";
}

function isRailwayHost(url) {
  return /up\.railway\.app$/i.test(normalizeBaseUrl(url).replace(/^https:\/\//i, "").split("/")[0] || "")
    || /\.up\.railway\.app$/i.test(normalizeBaseUrl(url));
}

function staticWaFallbacks() {
  const fromList = Array.isArray(CONFIG.WA_URLS) ? CONFIG.WA_URLS : [];
  const merged = [...fromList, CONFIG.WA_URL];
  const out = [];
  for (const raw of merged) {
    const clean = normalizeBaseUrl(raw);
    // Prefer Render A/B; Railway is only kept if nothing else exists (legacy).
    if (/^https:\/\/[^/\s]+/i.test(clean) && !out.includes(clean) && !isRailwayHost(clean)) out.push(clean);
  }
  return out;
}

function dedupeUrls(urls) {
  const out = [];
  for (const raw of urls || []) {
    const clean = normalizeBaseUrl(raw);
    if (/^https:\/\/[^/\s]+/i.test(clean) && !out.includes(clean)) out.push(clean);
  }
  return out;
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isSuspendedHostResponse(status, bodyText) {
  if (status === 503 && /service has been suspended/i.test(String(bodyText || ""))) return true;
  return false;
}

/** Probe /health; return { open:[], closed:[] }. Railway closed hosts are demoted. */
async function classifyWaHosts(candidates) {
  const open = [];
  const closed = [];
  for (const url of dedupeUrls(candidates)) {
    try {
      const r = await fetchWithTimeout(`${url}/health`, { cache: "no-store" }, 5000);
      const text = await r.text();
      if (!r.ok || isSuspendedHostResponse(r.status, text)) {
        closed.push(url);
        continue;
      }
      let body = null;
      try { body = JSON.parse(text); } catch { closed.push(url); continue; }
      if (body && body.state === "open") open.push(url);
      else closed.push(url);
    } catch {
      closed.push(url);
    }
  }
  // Prefer Render open hosts; never put closed Railway ahead of an open Render bot.
  const openRender = open.filter((u) => !isRailwayHost(u));
  const openOther = open.filter((u) => isRailwayHost(u));
  const closedRender = closed.filter((u) => !isRailwayHost(u));
  const closedRailway = closed.filter((u) => isRailwayHost(u));
  return [...openRender, ...openOther, ...closedRender, ...closedRailway];
}

function rememberWaUrls(urls, logPrimary) {
  const deduped = dedupeUrls(urls);
  if (!deduped.length) return staticWaFallbacks();
  const primary = logPrimary || deduped[0];
  if (!waUrlCache.urls || waUrlCache.urls[0] !== deduped[0]) {
    addLog(`🔗 Worker URL → ${primary}${deduped.length > 1 ? ` (+${deduped.length - 1} fallback)` : ""}`);
  }
  waUrlCache = { urls: deduped, at: Date.now() };
  return deduped;
}

async function resolveWaUrls(forceRefresh = false) {
  if (!forceRefresh && waUrlCache.urls?.length && Date.now() - waUrlCache.at < 5 * 60_000) {
    return waUrlCache.urls;
  }
  let raw = staticWaFallbacks();
  try {
    const portal = normalizeBaseUrl(CONFIG.PORTAL_URL || "https://ops.dropxlogistics.com");
    const r = await fetchWithTimeout(`${portal}/api/report-bot/worker/endpoint`, {
      headers: { "Authorization": `Bearer ${CONFIG.WA_TOKEN}` },
      cache: "no-store",
    }, 6000);
    if (r.ok) {
      const body = await r.json();
      const primary = normalizeBaseUrl(body.worker_url);
      const fromPortal = Array.isArray(body.fallbacks) ? body.fallbacks : [];
      // Static Render A/B first in the merge seed, so a stale Railway portal URL cannot win.
      raw = dedupeUrls([...staticWaFallbacks(), primary, ...fromPortal]);
    }
  } catch { /* use static */ }
  const ordered = await classifyWaHosts(raw);
  const openPrimary = ordered[0] || raw[0] || "";
  return rememberWaUrls(ordered.length ? ordered : raw, openPrimary);
}

async function resolveWaUrl(forceRefresh = false) {
  const urls = await resolveWaUrls(forceRefresh);
  return urls[0] || normalizeBaseUrl(CONFIG.WA_URL);
}

/** Only return a host whose /health says WhatsApp is open. Never guess a suspended/closed host. */
async function pickOpenWaUrl(candidates) {
  const ordered = await classifyWaHosts(candidates);
  for (const url of ordered) {
    // classifyWaHosts already put open hosts first; re-check the first open one quickly.
    try {
      const r = await fetchWithTimeout(`${url}/health`, { cache: "no-store" }, 5000);
      const text = await r.text();
      if (!r.ok || isSuspendedHostResponse(r.status, text)) continue;
      const body = JSON.parse(text);
      if (body && body.state === "open") return url;
    } catch { /* try next */ }
  }
  return "";
}

async function sendWhatsApp(stationCode, breachingRows, { overrideGroup, tabId, forceTestRef } = {}) {
  const to = overrideGroup || groupFor(stationCode);
  if (!to) { addLog(`⚠ ${stationCode}: no group JID — skipped`); return { ok: false, reason: "no_group" }; }

  const worst      = breachingRows.reduce((a, b) => (b.elapsedS ?? 0) > (a.elapsedS ?? 0) ? b : a, breachingRows[0]);
  const worstClock = worst.elapsedS != null ? fmtClock(worst.elapsedS) : null;
  const unassigned = breachingRows.filter(r => !r.associate || r.associate === "Unassigned" || r.associate === "No Idle Associates");
  const allAssigned = unassigned.length === 0;
  const orderWord = breachingRows.length === 1 ? "order" : "orders";
  const worstSuffix = worstClock ? ` (Worst ${worstClock})` : "";
  const bullet = allAssigned
    ? `Acceptance time over ${CONFIG.ACCEPTANCE_THRESHOLD_S}s SLA${worstSuffix}`
    : `${breachingRows.length} ${orderWord} pending acceptance${worstSuffix}`;
  const action = allAssigned
    ? "Ask people to accept fast"
    : "Move more people to picking or ask people to accept fast";
  const caption = [stationCode, `* ${bullet}`, "", action].join("\n");

  // Use browser screenshot if tab is available, else fall back to generated image
  let imageBase64;
  if (tabId) {
    try {
      imageBase64 = await captureTabScreenshot(tabId);
      addLog(`📸 ${stationCode}: screenshot captured`);
    } catch (e) {
      addLog(`⚠ ${stationCode}: screenshot failed (${e.message}), using generated image`);
    }
  }
  if (!imageBase64) {
    const blob     = await buildAlertImage(stationCode, breachingRows, CONFIG.ACCEPTANCE_THRESHOLD_S);
    const arrayBuf = await blob.arrayBuffer();
    const bytes    = new Uint8Array(arrayBuf);
    let binary = "";
    const CHUNK = 8192;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + CHUNK, bytes.length)));
    }
    imageBase64 = btoa(binary);
  }

  const windowId = Math.floor(Date.now() / cooldownMs());
  // Cooldown window keeps automatic re-alerts idempotent. Manual tests (and 504
  // retries below) use a fresh ref so a prior late/504 cache cannot fake ✅.
  let clientRef = (forceTestRef || overrideGroup)
    ? `ssmon_test_${stationCode}_${Date.now()}`
    : `ssmon_${stationCode}_${windowId}`;

  const buildBody = (ref) => JSON.stringify({ client_ref: ref, to, image_base64: imageBase64, mime: "image/jpeg", caption });
  // War-room Baileys accept is ~45s on Render + up to 15s receipt wait; keep headroom.
  const SEND_TIMEOUT_MS = 90_000;
  const postSend = async (url, ref) => fetchWithTimeout(`${url}/send`, {
    method: "POST",
    headers: { "Authorization": `Bearer ${CONFIG.WA_TOKEN}`, "Content-Type": "application/json" },
    body: buildBody(ref),
  }, SEND_TIMEOUT_MS);

  // Prefer an open WhatsApp host (portal + Render A/B). Never POST to a suspended service.
  let candidates = await resolveWaUrls(false);
  // resolveWaUrls already ordered open hosts first — use that without a second full probe pass.
  let usedUrl = candidates[0] || "";
  if (usedUrl) {
    const open = await pickOpenWaUrl([usedUrl]);
    usedUrl = open || (await pickOpenWaUrl(candidates));
  } else {
    usedUrl = await pickOpenWaUrl(candidates);
  }
  let r;
  let lastBody = "";
  let lastErr = "";
  const tried = new Set();

  if (!usedUrl) {
    waUrlCache = { urls: null, at: 0 };
    candidates = await resolveWaUrls(true);
    usedUrl = await pickOpenWaUrl(candidates);
  }
  if (!usedUrl) {
    throw new Error("WhatsApp send failed: no worker with /health state=open (Render A/B both down or portal stale)");
  }
  addLog(`↗ Sending via ${usedUrl}`);

  for (let attempt = 0; attempt < Math.max(candidates.length, 2); attempt++) {
    if (!usedUrl || tried.has(usedUrl)) {
      waUrlCache = { urls: null, at: 0 };
      candidates = await resolveWaUrls(true);
      usedUrl = await pickOpenWaUrl(candidates.filter((u) => !tried.has(u)));
    }
    if (!usedUrl) break;
    tried.add(usedUrl);
    try {
      r = await postSend(usedUrl, clientRef);
      lastErr = "";
    } catch (e) {
      r = null;
      lastErr = e?.name === "AbortError"
        ? `timeout after ${SEND_TIMEOUT_MS / 1000}s`
        : (e?.message || "network error");
    }
    if (r && r.ok) break;
    lastBody = r ? await r.text() : lastErr;
    if (r && isSuspendedHostResponse(r.status, lastBody)) {
      addLog(`⚠ ${usedUrl} suspended — skipping`);
    } else if (r && r.status === 504) {
      // 504 with a WhatsApp id = message already handed to WA (receipt wait expired).
      // Retrying with a new client_ref double-posts the same alert in the war room while
      // the extension still logs ❌ — that is what TTB3 just did.
      let postedId = parseSendId(lastBody);
      if (postedId) {
        addLog(`⚠ ${stationCode} → posted (${postedId}) but group ack was slow — not retrying`);
        r = { ok: true, status: 200 };
        lastBody = "";
        break;
      }
      // True accept timeout (no id yet): one fresh-ref retry on a cold socket.
      const retryRef = `${clientRef}_r${Date.now()}`;
      addLog(`⚠ ${usedUrl} accept timeout — retrying once`);
      await sleep(2000);
      try {
        r = await postSend(usedUrl, retryRef);
        lastBody = "";
        if (r.ok) {
          clientRef = retryRef;
          break;
        }
        lastBody = await r.text();
        postedId = r.status === 504 ? parseSendId(lastBody) : null;
        if (postedId) {
          addLog(`⚠ ${stationCode} → posted (${postedId}) but group ack was slow — not retrying`);
          r = { ok: true, status: 200 };
          lastBody = "";
          break;
        }
      } catch (e) {
        r = null;
        lastErr = e?.message || "network error";
        lastBody = lastErr;
      }
      if (r && r.ok) break;
    } else if (r && ![404, 502, 503].includes(r.status)) {
      break;
    } else if (!r) {
      addLog(`⚠ ${usedUrl} ${lastErr}`);
    }
    const nextList = candidates.filter((u) => !tried.has(u));
    const next = await pickOpenWaUrl(nextList.length ? nextList : (await resolveWaUrls(true)).filter((u) => !tried.has(u)));
    if (!next || next === usedUrl) break;
    addLog(`↻ Retrying send via ${next}`);
    usedUrl = next;
  }

  if (!r || !r.ok) {
    throw new Error(`WhatsApp send failed (${r ? r.status : "network"}): ${lastBody}`);
  }
  const dest = overrideGroup ? "testing" : "war_room";
  addLog(`✅ ${stationCode} → alert sent (worst ${worstClock}) → ${dest === "testing" ? "testing group" : "war room"}`);
  return { ok: true, station: stationCode, dest, to };
}

function parseSendId(body) {
  try {
    const id = JSON.parse(body || "{}")?.id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

// ── Send Test ──────────────────────────────────────────────────────────────────
async function sendTest() {
  // Prefer an explicit testing override; otherwise send to the station war room.
  // Never hardcode Dark Store Testing — that group is muted in the portal.
  const overrideGroup = CONFIG.TESTING_GROUP || "";
  const fakeRows = [{
    oid: "TEST", items: "3", associate: "testuser",
    elapsedText: "00:26", elapsedS: 26, slaText: "00:15", slaS: 15, red: true,
  }];
  // Force a unique client_ref path: reuse the testing-group branch (timestamp ref)
  // even when posting to the live war room, so Test never hits a cooldown cache.
  const forceUnique = { forceTestRef: true };
  const tab = await getSiteSummaryTab().catch(() => null);
  if (tab) {
    try {
      // Make tab active so captureVisibleTab works
      await browser.tabs.update(tab.id, { active: true }).catch(() => {});
      await sleep(300);
      const data = await sendToTab(tab.id, { type: "READ_SITE_SUMMARY" });
      const storeId     = data?.storeId;
      const stationCode = CONFIG.STORE_MAP[storeId] || "TEST";
      const realRows    = (data?.rows || []).filter(r => r.elapsedS != null && r.elapsedS > 0);
      const rows        = realRows.length ? realRows : fakeRows;
      const result = await sendWhatsApp(stationCode, rows, {
        overrideGroup: overrideGroup || undefined,
        tabId: tab.id,
        ...forceUnique,
      });
      addLog(`🔔 Test sent for ${stationCode}`);
      return { ok: true, ...result };
    } catch (e) {
      // Do not fake-succeed after a real station send failed — that showed ✅ while WhatsApp stayed empty.
      addLog(`❌ Test send failed: ${e.message}`);
      return { ok: false, error: e.message };
    }
  }
  try {
    const result = await sendWhatsApp(CONFIG.STATIONS[0] || "TEST", fakeRows, {
      overrideGroup: overrideGroup || undefined,
      ...forceUnique,
    });
    addLog("🔔 Test sent (fake data — no Site Summary tab open)");
    return { ok: true, ...result };
  } catch (e) {
    addLog(`❌ Test send failed: ${e.message}`);
    return { ok: false, error: e.message };
  }
}

// ── Core: check one station ───────────────────────────────────────────────────
async function checkStation(tabId, stationCode, storeId) {
  currentStation = stationCode;

  // Remember which tab was active so we can restore it on every exit path
  const prevTabs = await browser.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  const prevTabId = prevTabs[0]?.id ?? null;

  async function restorePrevTab() {
    if (prevTabId && prevTabId !== tabId) {
      await browser.tabs.update(prevTabId, { active: true }).catch(() => {});
    }
  }

  addLog(`→ Switching to ${stationCode}…`);

  // Bring tab to foreground — shadow DOM needs to be visible for kat-dropdown
  // options to render, and captureVisibleTab needs the tab active for screenshot.
  await browser.tabs.update(tabId, { active: true }).catch(() => {});

  // Send SWITCH_STATION: content.js polls until the shadow <select> is ready,
  // sets its value, and waits for React to confirm via the attribute.
  try {
    const switchResult = await sendToTab(tabId, { type: "SWITCH_STATION", storeId });
    if (!switchResult?.ok) addLog(`⚠ ${stationCode}: switch not confirmed (${switchResult?.reason ?? "timeout"})`);
  } catch (e) {
    addLog(`⚠ ${stationCode}: switch failed — ${e.message}`);
    await restorePrevTab();
    return;
  }

  // Wait for data fetch to complete
  const waitMs = switchWaitFor(stationCode);
  addLog(`${stationCode}: waiting ${waitMs / 1000}s for data to load…`);
  await sleep(waitMs);

  // Guard: if stopped or paused while sleeping, bail
  if (!monitoring || paused) {
    await restorePrevTab();
    return;
  }

  let data;
  try {
    data = await sendToTab(tabId, { type: "READ_SITE_SUMMARY" });
  } catch (e) {
    addLog(`⚠ ${stationCode}: read failed — ${e.message}`);
    await restorePrevTab();
    return;
  }

  if (!data?.onSiteSummary) {
    addLog(`⚠ ${stationCode}: not on Site Summary`);
    await restorePrevTab();
    return;
  }

  // Prefer "pending acceptance" (red + unassigned). Only if none, alert assigned
  // rows that are still over the acceptance SLA ("Acceptance time over 15s SLA").
  const UNASSIGNED = ["Unassigned", "No Idle Associates", ""];
  const isUnassigned = r => !r.associate || UNASSIGNED.includes(r.associate.trim());
  const thresholdS = Number(CONFIG.ACCEPTANCE_THRESHOLD_S) || 15;
  const isOverSla = r => {
    if (r.red === true) return true;
    if (r.elapsedS == null) return false;
    const sla = r.slaS != null ? r.slaS : thresholdS;
    return r.elapsedS > sla;
  };
  const allRows = data.rows || [];
  const pendingRows = allRows.filter(r => isOverSla(r) && isUnassigned(r));
  const bannerCount = data.bannerPendingCount ?? null;

  addLog(`${stationCode}: pending=${pendingRows.length} banner=${bannerCount}`);
  // Use banner count to catch unassigned rows not in DOM (pagination/scroll)
  let breaching = pendingRows;
  if (bannerCount !== null && bannerCount > pendingRows.length) {
    const extra = bannerCount - pendingRows.length;
    const synthetic = Array.from({ length: extra }, () => ({
      oid: "—", items: "—", pct: "—", associate: "No Idle Associates",
      elapsedText: null, elapsedS: null, slaText: "00:15", slaS: 15, red: true,
    }));
    breaching = [...pendingRows, ...synthetic];
  }

  // No pending acceptance → check assigned orders still over SLA
  if (breaching.length === 0) {
    breaching = allRows.filter(r => isOverSla(r) && !isUnassigned(r));
    if (breaching.length) {
      addLog(`${stationCode}: no pending; ${breaching.length} assigned over ${thresholdS}s SLA`);
    }
  }

  addLog(`${stationCode}: ${(data.rows||[]).length} orders, ${breaching.length} breaching`);

  if (breaching.length === 0) {
    await restorePrevTab();
    return;
  }

  if (isOnCooldown(stationCode)) {
    addLog(`${stationCode}: cooldown ${cooldownRemainingSec(stationCode)}s left — skipped (no WhatsApp)`);
    await restorePrevTab();
    return;
  }

  // Tab is already in foreground — screenshot + send, then restore
  try {
    await sendWhatsApp(stationCode, breaching, { tabId });
    markSent(stationCode);
  } catch (e) {
    addLog(`❌ ${stationCode}: send error — ${e.message}`);
  }

  await restorePrevTab();
}

// ── Full cycle ─────────────────────────────────────────────────────────────────
let cycleRunning = false;

async function runCycle() {
  if (!monitoring || paused) return;
  if (cycleRunning) { addLog("⚠ cycle already running — skipped"); return; }
  cycleRunning = true;
  statusMsg = "Running cycle…";
  addLog("── cycle start ──");

  let tab;
  try { tab = await ensureSiteSummaryTab(); } catch (e) { addLog(`❌ Tab error: ${e.message}`); statusMsg = "Error — no tab"; cycleRunning = false; scheduleNext(); return; }
  if (!tab) { addLog("❌ No Site Summary tab"); statusMsg = "Error — no tab"; cycleRunning = false; scheduleNext(); return; }

  const codeToStore = {};
  for (const [id, code] of Object.entries(CONFIG.STORE_MAP)) codeToStore[code] = id;

  for (const stationCode of CONFIG.STATIONS) {
    if (!monitoring || paused) break;
    const storeId = codeToStore[stationCode];
    if (!storeId) { addLog(`⚠ ${stationCode}: no storeId`); continue; }
    try { await checkStation(tab.id, stationCode, storeId); }
    catch (e) { addLog(`❌ ${stationCode}: ${e.message}`); }
    if (monitoring && !paused) await sleep(400);
  }

  currentStation = null;
  lastCycleAt    = Date.now();
  cycleRunning   = false;
  statusMsg      = paused ? "Paused" : "Watching…";
  addLog("── cycle done ──");
  updateBadge();
  scheduleNext();
}

function scheduleNext() {
  if (!monitoring || paused) return;
  cycleTimer = setTimeout(runCycle, CONFIG.CYCLE_INTERVAL_S * 1000);
}

// ── Badge ──────────────────────────────────────────────────────────────────────
function updateBadge() {
  const offIcons = {
    32: "icons/icon-off.png",
    48: "icons/icon-off-48.png",
    128: "icons/icon-off-128.png",
  };
  const onIcons = {
    32: "icons/icon-on.png",
    48: "icons/icon-on-48.png",
    128: "icons/icon-on-128.png",
  };
  try {
    browser.browserAction.setIcon({ path: monitoring ? onIcons : offIcons });
  } catch { /* temporary add-on / missing icons */ }

  if (!monitoring)       { browser.browserAction.setBadgeText({ text: "" }); return; }
  if (paused)            { browser.browserAction.setBadgeText({ text: "⏸" }); browser.browserAction.setBadgeBackgroundColor({ color: "#6366f1" }); return; }
  if (currentStation)    { browser.browserAction.setBadgeText({ text: currentStation.slice(0,4) }); browser.browserAction.setBadgeBackgroundColor({ color: "#d97706" }); return; }
  browser.browserAction.setBadgeText({ text: "ON" });
  browser.browserAction.setBadgeBackgroundColor({ color: "#16a34a" });
}

// ── Start / Pause / Resume / Stop ──────────────────────────────────────────────
function startMonitoring() {
  if (monitoring && !paused) return;
  monitoring = true; paused = false;
  clearCooldowns();
  statusMsg  = "Starting…";
  addLog("▶ Monitoring started");
  browser.storage.local.set({ monitoring: true });
  updateBadge();
  runCycle();
}

function pauseMonitoring() {
  if (!monitoring) return;
  paused    = true;
  statusMsg = "Paused";
  if (cycleTimer) { clearTimeout(cycleTimer); cycleTimer = null; }
  addLog("⏸ Paused");
  updateBadge();
}

function resumeMonitoring() {
  if (!monitoring || !paused) return;
  paused    = false;
  statusMsg = "Resuming…";
  addLog("▶ Resumed");
  updateBadge();
  runCycle();
}

function stopMonitoring() {
  monitoring = false; paused = false;
  if (cycleTimer) { clearTimeout(cycleTimer); cycleTimer = null; }
  currentStation = null;
  statusMsg = "Stopped";
  addLog("⏹ Stopped");
  browser.storage.local.set({ monitoring: false });
  updateBadge();
}

// ── Message handler ────────────────────────────────────────────────────────────
browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "GET_STATUS") {
    sendResponse({ monitoring, paused, statusMsg, lastCycleAt, currentStation, log: log.slice(0, 30) });
    return false;
  }
  if (msg.type === "START")   { startMonitoring();   sendResponse({ ok: true }); return false; }
  if (msg.type === "PAUSE")   { pauseMonitoring();   sendResponse({ ok: true }); return false; }
  if (msg.type === "RESUME")  { resumeMonitoring();  sendResponse({ ok: true }); return false; }
  if (msg.type === "STOP")    { stopMonitoring();    sendResponse({ ok: true }); return false; }
  if (msg.type === "RUN_NOW") {
    if (!monitoring) startMonitoring();
    else { clearTimeout(cycleTimer); cycleTimer = null; paused = false; runCycle(); }
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === "REFRESH_TAB") {
    refreshSiteSummaryTab().then(r => sendResponse(r));
    return true;
  }
  if (msg.type === "SEND_TEST") {
    sendTest().then(r => sendResponse(r)).catch(e => sendResponse({ ok: false, error: e.message }));
    return true;
  }
});

// ── Restore on startup ──────────────────────────────────────────────────────────
browser.storage.local.get(["monitoring"]).then(stored => {
  if (stored.monitoring) startMonitoring();
});
