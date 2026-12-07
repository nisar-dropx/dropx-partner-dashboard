/**
 * Grocery Central (IhmTransshipDashboards) JSON client — inbound tranship list used to suppress
 * Stow Pendency after reconciliation. Same Midway cookies as the operator's Firefox session.
 */
import { readFileSync } from "node:fs";
import { IrtSessionError } from "./irt-client.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:153.0) Gecko/20100101 Firefox/153.0";
const CLIENT_ID = "IhmTransshipDashboards";
const STORE_TYPE = "HDNI";

class RetryableError extends Error {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param opts.base          https://grocerycentral.amazon.dev
 * @param opts.cookieHeader  Midway / __Host-mons-* cookies
 */
export function liveGcFetcher({
  base,
  cookieHeader,
  timeoutMs = 45000,
  retries = 2,
  retryDelaysMs = [2000, 5000],
}) {
  const root = String(base || "").replace(/\/$/, "");
  const calls = [];

  async function attempt(path, body) {
    let res;
    try {
      res = await fetch(`${root}${path}`, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Accept: "application/json, */*",
          "Content-Type": "application/json",
          "User-Agent": UA,
          Cookie: cookieHeader,
          Referer: `${root}/ihm-transship-dashboards`,
          Origin: root,
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw new RetryableError(
        `${err?.name === "TimeoutError" || err?.name === "AbortError" ? `timeout after ${timeoutMs}ms` : (err?.message ?? err)}`,
      );
    }
    if (res.status >= 300 && res.status < 400) {
      throw new IrtSessionError(`Grocery Central redirected to login (${res.status}) - session expired`, res.status);
    }
    if (res.status === 401 || res.status === 403) {
      throw new IrtSessionError(`Grocery Central rejected the session (${res.status})`, res.status);
    }
    let text;
    try {
      text = await res.text();
    } catch (err) {
      throw new RetryableError(`body read failed: ${err?.message ?? err}`);
    }
    if (res.status === 429 || res.status >= 500) throw new RetryableError(`HTTP ${res.status}: ${text.slice(0, 120)}`);
    if (!res.ok) throw new Error(`GC ${path} -> HTTP ${res.status}: ${text.slice(0, 200)}`);
    const type = res.headers.get("content-type") ?? "";
    if (!type.includes("json") && /<html/i.test(text)) {
      throw new IrtSessionError(`GC ${path} returned HTML (login page?)`, res.status);
    }
    return text ? JSON.parse(text) : {};
  }

  async function postWithRetry(path, body) {
    const t0 = Date.now();
    let attempts = 0;
    for (;;) {
      attempts++;
      try {
        const out = await attempt(path, body);
        calls.push({ path, ms: Date.now() - t0, attempts, ok: true });
        return out;
      } catch (err) {
        if (err instanceof RetryableError && attempts <= retries) {
          await sleep(retryDelaysMs[Math.min(attempts - 1, retryDelaysMs.length - 1)] ?? 0);
          continue;
        }
        calls.push({ path, ms: Date.now() - t0, attempts, ok: false });
        if (err instanceof RetryableError) throw new Error(`GC ${path}: ${err.message} (after ${attempts} attempts)`);
        throw err;
      }
    }
  }

  return {
    kind: "live-gc",
    postJson: (path, body) => postWithRetry(path, body),
    stats() {
      return { calls: calls.length, failed: calls.filter((c) => !c.ok).length, all: calls };
    },
  };
}

/** Replay getTransshipmentsV2 responses from a Grocery Central HAR (keyed by storeId). */
export function harGcFetcher(harPath) {
  const har = JSON.parse(readFileSync(harPath, "utf8"));
  const byStore = new Map();
  for (const e of har.log?.entries ?? []) {
    if (!e.request?.url?.includes("/dub/serenity/getTransshipmentsV2")) continue;
    if (e.response?.status !== 200 || !e.response.content?.text) continue;
    let req = {};
    try {
      req = JSON.parse(e.request.postData?.text || "{}");
    } catch {
      continue;
    }
    const storeId = req.storeId;
    if (!storeId) continue;
    let text = e.response.content.text;
    if (e.response.content.encoding === "base64") text = Buffer.from(text, "base64").toString("utf8");
    byStore.set(storeId, text);
  }
  return {
    kind: "har-gc",
    async postJson(path, body) {
      if (!path.includes("getTransshipmentsV2")) {
        throw new Error(`HAR GC replay only supports getTransshipmentsV2 (got ${path})`);
      }
      const hit = byStore.get(body?.storeId);
      if (hit === undefined) return { transshipManifestsListV2: [] };
      return JSON.parse(hit);
    },
  };
}

export function gcApi(fetcher) {
  return {
    async transshipmentsV2(storeId) {
      const res = await fetcher.postJson("/dub/serenity/getTransshipmentsV2", {
        storeId,
        storeType: STORE_TYPE,
        clientId: CLIENT_ID,
      });
      return res?.transshipManifestsListV2 ?? [];
    },
  };
}

export const GC_COOKIE_NAMES = ["__Host-mons-sid", "__Host-mons-ubid", "__Host-mons-st", "__Host-mselc", "__Host-mons-sidp"];
export const GC_REQUIRED_COOKIES = ["__Host-mons-sid", "__Host-mons-ubid"];
