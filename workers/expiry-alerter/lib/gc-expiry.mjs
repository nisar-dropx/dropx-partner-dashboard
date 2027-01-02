/** Grocery Central inventory expiration snapshot client. HAR: POST /zaz/prod/inventoryaudit/getInventorySnapshot */
import { readFileSync } from "node:fs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:153.0) Gecko/20100101 Firefox/153.0";

export class GcSessionError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "GcSessionError";
    this.status = status;
  }
}

export async function fetchInventorySnapshot({
  base = "https://grocerycentral.amazon.dev",
  cookieHeader,
  store,
  timeoutMs = 60_000,
}) {
  const root = String(base).replace(/\/$/, "");
  const items = [];
  let lastEvaluatedKey = null;
  for (let page = 0; page < 40; page++) {
    const body = {
      warehouseId: store.warehouseId,
      businessTag: "HDNI",
      storeId: store.storeId,
      onlyInStock: true,
    };
    if (lastEvaluatedKey) body.lastEvaluatedKey = lastEvaluatedKey;
    const res = await fetch(`${root}/zaz/prod/inventoryaudit/getInventorySnapshot`, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: "application/json, */*",
        "Content-Type": "application/json",
        "User-Agent": UA,
        Cookie: cookieHeader,
        Referer: `${root}/ihm-inv-expiration-audit-dashboard/inventory-expiration-audit-main-page`,
        Origin: root,
      },
      body: JSON.stringify(body),
    });
    if (res.status >= 300 && res.status < 400) {
      throw new GcSessionError(`Grocery Central redirected to login (${res.status})`, res.status);
    }
    if (res.status === 401 || res.status === 403) {
      throw new GcSessionError(`Grocery Central rejected the session (${res.status})`, res.status);
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`getInventorySnapshot ${store.code}: HTTP ${res.status} ${text.slice(0, 200)}`);
    if (/<html/i.test(text)) throw new GcSessionError("getInventorySnapshot returned HTML (login page?)", res.status);
    const data = text ? JSON.parse(text) : {};
    items.push(...(data.inventoryItemList ?? []));
    lastEvaluatedKey = data.lastEvaluatedKey ?? null;
    if (!lastEvaluatedKey) break;
  }
  return items;
}

function harMatchesStore(req, store) {
  if (req.storeId && req.storeId !== store.storeId) return false;
  if (req.warehouseId && req.warehouseId !== store.warehouseId) return false;
  return Boolean(req.storeId || req.warehouseId);
}

export function snapshotFromHar(harPath, store) {
  const har = JSON.parse(readFileSync(harPath, "utf8"));
  const items = [];
  let found = false;
  for (const entry of har.log?.entries ?? []) {
    if (!String(entry.request?.url ?? "").includes("getInventorySnapshot")) continue;
    if (entry.response?.status !== 200) continue;
    let req = {};
    try {
      req = JSON.parse(entry.request.postData?.text || "{}");
    } catch {
      continue;
    }
    if (!harMatchesStore(req, store)) continue;
    let text = entry.response.content?.text || "";
    if (entry.response.content?.encoding === "base64") text = Buffer.from(text, "base64").toString("utf8");
    const data = text ? JSON.parse(text) : {};
    items.push(...(data.inventoryItemList ?? []));
    found = true;
  }
  return found ? items : null;
}
