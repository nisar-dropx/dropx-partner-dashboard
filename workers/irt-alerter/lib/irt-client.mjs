/**
 * IRT JSON client. Two interchangeable fetchers:
 *   - liveFetcher: real HTTPS with the Firefox session cookies
 *   - harFetcher:  replays responses from a HAR capture (offline verification / tests)
 *
 * All endpoints were taken from the HAR (amazonnow-ops.tez.amazon.dev_Archive).
 */
import { readFileSync } from "node:fs";

export class IrtSessionError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "IrtSessionError";
    this.status = status;
  }
}

export class IrtNotInHarError extends Error {
  constructor(key) {
    super(`Not in HAR replay: ${key}`);
    this.name = "IrtNotInHarError";
  }
}

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:153.0) Gecko/20100101 Firefox/153.0";

class RetryableError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Limits how many requests are in flight at once (the IRT backend is slow when hit in parallel). */
function createLimiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => {
      active--;
      next();
    });
  };
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
}

/**
 * @param opts.timeoutMs      per attempt
 * @param opts.retries        extra attempts on timeout / network error / HTTP 429 / 5xx (never on session errors)
 * @param opts.retryDelaysMs  wait before each retry
 * @param opts.maxConcurrent  max requests in flight
 */
export function liveFetcher({
  base,
  cookieHeader,
  timeoutMs = 45000,
  retries = 2,
  retryDelaysMs = [2000, 5000],
  maxConcurrent = 3,
}) {
  const root = base.replace(/\/$/, "");
  const limit = createLimiter(Math.max(1, maxConcurrent));
  const calls = [];

  async function attempt(path) {
    let res;
    try {
      res = await fetch(`${root}${path}`, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Accept: "application/json, */*",
          "User-Agent": UA,
          Cookie: cookieHeader,
          Referer: `${root}/irt/my-stores`,
        },
      });
    } catch (err) {
      // AbortSignal.timeout -> TimeoutError; fetch failures -> TypeError. Both are worth retrying.
      throw new RetryableError(`${err?.name === "TimeoutError" || err?.name === "AbortError" ? `timeout after ${timeoutMs}ms` : (err?.message ?? err)}`);
    }
    // ALB OIDC sends a 302 to the Midway login when the session cookie is missing/expired.
    if (res.status >= 300 && res.status < 400) {
      throw new IrtSessionError(`IRT redirected to login (${res.status}) - session expired`, res.status);
    }
    if (res.status === 401 || res.status === 403) {
      throw new IrtSessionError(`IRT rejected the session (${res.status})`, res.status);
    }
    let text;
    try {
      text = await res.text();
    } catch (err) {
      throw new RetryableError(`body read failed: ${err?.name === "TimeoutError" ? `timeout after ${timeoutMs}ms` : (err?.message ?? err)}`);
    }
    if (res.status === 429 || res.status >= 500) throw new RetryableError(`HTTP ${res.status}: ${text.slice(0, 120)}`);
    if (!res.ok) throw new Error(`IRT ${path} -> HTTP ${res.status}: ${text.slice(0, 200)}`);
    const type = res.headers.get("content-type") ?? "";
    if (!type.includes("json")) {
      if (/<html/i.test(text)) throw new IrtSessionError(`IRT ${path} returned HTML (login page?)`, res.status);
      throw new Error(`IRT ${path} returned unexpected content-type ${type}`);
    }
    return JSON.parse(text);
  }

  async function getWithRetry(path) {
    const t0 = Date.now();
    let attempts = 0;
    for (;;) {
      attempts++;
      try {
        const out = await attempt(path);
        calls.push({ path, ms: Date.now() - t0, attempts, ok: true });
        return out;
      } catch (err) {
        if (err instanceof RetryableError && attempts <= retries) {
          await sleep(retryDelaysMs[Math.min(attempts - 1, retryDelaysMs.length - 1)] ?? 0);
          continue;
        }
        calls.push({ path, ms: Date.now() - t0, attempts, ok: false });
        if (err instanceof RetryableError) throw new Error(`IRT ${path}: ${err.message} (after ${attempts} attempts)`);
        throw err;
      }
    }
  }

  return {
    kind: "live",
    getJson: (path) => limit(() => getWithRetry(path)),
    /** Timing summary for logs: slowest calls first. */
    stats() {
      const sorted = [...calls].sort((a, b) => b.ms - a.ms);
      return {
        calls: calls.length,
        failed: calls.filter((c) => !c.ok).length,
        retried: calls.filter((c) => c.attempts > 1).length,
        totalMs: calls.reduce((s, c) => s + c.ms, 0),
        slowest: sorted.slice(0, 5),
        all: sorted,
      };
    },
  };
}

export function harFetcher(harPath) {
  const har = JSON.parse(readFileSync(harPath, "utf8"));
  const byKey = new Map(); // later captures overwrite earlier ones (= latest data)
  for (const e of har.log.entries) {
    if (!e.request.url.includes("/irt/api/")) continue;
    if (e.response.status !== 200 || !e.response.content?.text) continue;
    if (!(e.response.content.mimeType ?? "").includes("json")) continue;
    const u = new URL(e.request.url);
    let text = e.response.content.text;
    if (e.response.content.encoding === "base64") text = Buffer.from(text, "base64").toString("utf8");
    byKey.set(u.pathname + u.search, text);
  }
  return {
    kind: "har",
    async getJson(path) {
      const hit = byKey.get(path);
      if (hit === undefined) {
        // The HAR only holds the days the operator expanded. For replay purposes an uncaptured
        // shipment day behaves like "no shipments yet" (what a 06:30 run sees for today).
        if (path.startsWith("/irt/api/transshipments?")) {
          return { transshipments: [], pagination: { page: 1, page_size: 50, total_rows: 0, total_pages: 1 } };
        }
        throw new IrtNotInHarError(path);
      }
      return JSON.parse(hit);
    },
  };
}

const enc = encodeURIComponent;

/** Endpoint helpers. Every function returns parsed JSON. */
export function irtApi(fetcher) {
  const g = (p) => fetcher.getJson(p);
  return {
    dataFreshness: () => g("/irt/api/data-freshness"),
    myStores: () => g("/irt/api/my-stores?page=1&page_size=20&sort=pending"),
    storeStats: (s) => g(`/irt/api/store-stats/${enc(s)}`),
    storeAlerts: (s) => g(`/irt/api/store-alerts/${enc(s)}`),
    storeSummary: (s) => g(`/irt/api/store-summary/${enc(s)}`),
    transshipments: (s, date, page = 1, pageSize = 50) =>
      g(`/irt/api/transshipments?site_id=${enc(s)}&date=${enc(date)}&page=${page}&page_size=${pageSize}`),
    reconConfig: (s) => g(`/irt/api/irt/recon-ticket/config?site=${enc(s)}`),
    reconRecords: (s) => g(`/irt/api/irt/recon-ticket/for-site/${enc(s)}`),
    iolPivot: (s) => g(`/irt/api/iol/pivot?level=site&scope=${enc(s)}`),
  };
}
