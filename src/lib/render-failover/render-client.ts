import type { RenderServiceInfo } from "./types.ts";

export class RenderApiError extends Error {
  status: number;
  path: string;
  constructor(message: string, status: number, path: string) {
    super(message);
    this.status = status;
    this.path = path;
  }
}

export type RenderClientOptions = {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  timeoutMs?: number;
};

type Json = Record<string, any>;

export type RenderClient = ReturnType<typeof createRenderClient>;

function normalizeService(raw: Json): RenderServiceInfo {
  const details = (raw.serviceDetails ?? {}) as Json;
  return {
    id: String(raw.id),
    name: String(raw.name ?? ""),
    type: String(raw.type ?? ""),
    suspended: raw.suspended === "suspended",
    suspenders: Array.isArray(raw.suspenders) ? raw.suspenders.map(String) : [],
    url: typeof details.url === "string" && details.url ? details.url.replace(/\/+$/, "") : null,
    region: (details.region ?? raw.region ?? null) as string | null,
    plan: (details.plan ?? raw.plan ?? null) as string | null,
    ownerId: (raw.ownerId ?? null) as string | null
  };
}

/**
 * Minimal Render API v1 client. Only calls that are safe to repeat are retried (reads, suspend,
 * resume, env-var PUT); creating a service or deploying is attempted exactly once so a timeout can
 * never produce two. Error messages carry the status and path but never request bodies, so env
 * values cannot leak into logs.
 */
export function createRenderClient(options: RenderClientOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = (options.baseUrl ?? "https://api.render.com/v1").replace(/\/+$/, "");
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxRetries = options.maxRetries ?? 3;
  const timeoutMs = options.timeoutMs ?? 20_000;

  async function request(method: string, path: string, opts: { body?: unknown; retry?: boolean } = {}) {
    const retry = opts.retry ?? method === "GET";
    let lastError: unknown;
    for (let attempt = 0; attempt <= (retry ? maxRetries : 0); attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(`${baseUrl}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            accept: "application/json",
            ...(opts.body === undefined ? {} : { "content-type": "application/json" })
          },
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
          signal: controller.signal
        });
        const text = await response.text();
        if (response.status === 429 || response.status >= 500) {
          const retryAfter = Number(response.headers.get("retry-after"));
          lastError = new RenderApiError(`Render ${method} ${path} -> ${response.status}`, response.status, path);
          if (attempt < (retry ? maxRetries : 0)) {
            await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : 800 * 2 ** attempt);
            continue;
          }
          throw lastError;
        }
        let json: unknown = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        if (!response.ok) {
          const message = String((json as Json | null)?.message ?? "").slice(0, 200);
          throw new RenderApiError(`Render ${method} ${path} -> ${response.status}${message ? `: ${message}` : ""}`, response.status, path);
        }
        return json;
      } catch (error) {
        if (error instanceof RenderApiError) throw error;
        lastError = new RenderApiError(`Render ${method} ${path} failed: ${error instanceof Error ? error.name : "network error"}`, 0, path);
        if (attempt < (retry ? maxRetries : 0)) {
          await sleep(800 * 2 ** attempt);
          continue;
        }
        throw lastError;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError;
  }

  return {
    async listOwners(): Promise<Array<{ id: string; name: string; type: string }>> {
      const rows = (await request("GET", "/owners?limit=20")) as Json[] | null;
      return (rows ?? []).map((row) => ({ id: String(row.owner?.id), name: String(row.owner?.name ?? ""), type: String(row.owner?.type ?? "") }));
    },

    /** All services in the workspace, following the cursor so none are missed past 100. */
    async listServices(): Promise<RenderServiceInfo[]> {
      const services: RenderServiceInfo[] = [];
      let cursor = "";
      for (let page = 0; page < 20; page++) {
        const rows = (await request("GET", `/services?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)) as Json[] | null;
        if (!rows?.length) break;
        for (const row of rows) services.push(normalizeService(row.service ?? row));
        cursor = String(rows[rows.length - 1]?.cursor ?? "");
        if (!cursor || rows.length < 100) break;
      }
      return services;
    },

    async getService(id: string): Promise<Json> {
      return (await request("GET", `/services/${id}`)) as Json;
    },

    async suspend(id: string) {
      await request("POST", `/services/${id}/suspend`, { retry: true });
    },

    async resume(id: string) {
      await request("POST", `/services/${id}/resume`, { retry: true });
    },

    /** Starts a deploy of the latest commit. Not retried: a timed-out call may still have started one. */
    async deploy(id: string): Promise<string | null> {
      const json = (await request("POST", `/services/${id}/deploys`, { body: { clearCache: "do_not_clear" }, retry: false })) as Json | null;
      return json?.id ? String(json.id) : null;
    },

    async latestDeploy(id: string): Promise<{ id: string; status: string; createdAt: string } | null> {
      const rows = (await request("GET", `/services/${id}/deploys?limit=1`)) as Json[] | null;
      const deploy = rows?.[0]?.deploy ?? rows?.[0];
      return deploy?.id ? { id: String(deploy.id), status: String(deploy.status ?? ""), createdAt: String(deploy.createdAt ?? "") } : null;
    },

    async getEnvVars(id: string): Promise<Record<string, string>> {
      const rows = (await request("GET", `/services/${id}/env-vars?limit=100`)) as Json[] | null;
      const vars: Record<string, string> = {};
      for (const row of rows ?? []) {
        const item = row.envVar ?? row;
        if (item?.key) vars[String(item.key)] = String(item.value ?? "");
      }
      return vars;
    },

    async setEnvVar(id: string, key: string, value: string) {
      await request("PUT", `/services/${id}/env-vars/${encodeURIComponent(key)}`, { body: { value }, retry: true });
    },

    /** Raw hourly bandwidth series for one service. Render rejects multi-region bulk queries. */
    async bandwidth(id: string, startIso: string, endIso: string): Promise<unknown> {
      return request("GET", `/metrics/bandwidth?resource=${encodeURIComponent(id)}&startTime=${encodeURIComponent(startIso)}&endTime=${encodeURIComponent(endIso)}`);
    },

    async createService(body: unknown): Promise<Json> {
      return (await request("POST", "/services", { body, retry: false })) as Json;
    }
  };
}
