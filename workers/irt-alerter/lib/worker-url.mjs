/**
 * Resolve the live Report Bot URL the same way the Site Summary extension does:
 * portal /api/report-bot/worker/endpoint (active + Render A/B fallbacks), then
 * static env fallbacks. Prefer a host whose /health says state === "open".
 */

const DEFAULT_FALLBACKS = [
  "https://dropx-report-bot.onrender.com",
  "https://dropx-report-bot-uald.onrender.com",
];

export function normalizeBaseUrl(url) {
  return typeof url === "string" ? url.trim().replace(/\/+$/, "") : "";
}

function dedupe(urls) {
  const out = [];
  for (const raw of urls) {
    const clean = normalizeBaseUrl(raw);
    if (/^https:\/\/[^/\s]+/i.test(clean) && !out.includes(clean)) out.push(clean);
  }
  return out;
}

export function staticFallbacks(env = process.env) {
  const fromEnv = String(env.WHATSAPP_WORKER_URLS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return dedupe([
    ...fromEnv,
    env.WHATSAPP_WORKER_URL,
    ...DEFAULT_FALLBACKS,
  ]);
}

export async function fetchWorkerCandidates({
  portalUrl = process.env.PORTAL_URL,
  token = process.env.WHATSAPP_WORKER_TOKEN,
  fetchImpl = fetch,
  timeoutMs = 8_000,
  env = process.env,
} = {}) {
  const fallback = staticFallbacks(env);
  const portal = normalizeBaseUrl(portalUrl);
  if (!portal || !token) return fallback;

  try {
    const res = await fetchImpl(`${portal}/api/report-bot/worker/endpoint`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return fallback;
    const body = await res.json();
    return dedupe([body.worker_url, ...(Array.isArray(body.fallbacks) ? body.fallbacks : []), ...fallback]);
  } catch {
    return fallback;
  }
}

export async function pickOpenWorkerUrl(candidates, { fetchImpl = fetch, timeoutMs = 5_000 } = {}) {
  const list = dedupe(candidates || []);
  for (const url of list) {
    try {
      const res = await fetchImpl(`${url}/health`, {
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) continue;
      const body = await res.json();
      if (body?.state === "open") return url;
    } catch {
      /* try next */
    }
  }
  return list[0] || "";
}

/** Cached briefly so a full IRT tick does not re-hit the portal for every card. */
let cache = { urls: null, at: 0 };

export async function resolveWhatsAppWorkerUrl(opts = {}) {
  const ttlMs = opts.ttlMs ?? 5 * 60_000;
  const force = Boolean(opts.forceRefresh);
  if (!force && cache.urls?.length && Date.now() - cache.at < ttlMs) {
    return pickOpenWorkerUrl(cache.urls, opts);
  }
  const urls = await fetchWorkerCandidates(opts);
  cache = { urls, at: Date.now() };
  return pickOpenWorkerUrl(urls, opts);
}

export function clearWorkerUrlCache() {
  cache = { urls: null, at: 0 };
}
