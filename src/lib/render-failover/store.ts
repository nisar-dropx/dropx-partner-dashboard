import { parseMode } from "./config.ts";
import type { EventLevel, FailoverState, Provider, Phase, SwitchTransition } from "./types.ts";

/** The slice of a supabase-js client this module uses, so tests and the CLI can supply their own. */
export type Db = { from(table: string): any };

export class LockLostError extends Error {}

export type StatePatch = Partial<FailoverState> & { lastEval?: unknown; lastEvalAt?: string | null };

export type StoreApi = {
  load(): Promise<FailoverState>;
  /** Fenced: only the lock holder may write, so a stale run cannot overwrite a newer one. */
  save(patch: StatePatch): Promise<void>;
  tryLock(ttlSeconds: number): Promise<boolean>;
  unlock(): Promise<void>;
  event(kind: string, level: EventLevel, detail?: Record<string, unknown>): Promise<void>;
};

const COLUMN: Record<keyof FailoverState | "lastEval" | "lastEvalAt", string> = {
  activeProvider: "active_provider",
  modeOverride: "mode_override",
  activeSince: "active_since",
  switchedUtcMonth: "switched_utc_month",
  phase: "phase",
  transition: "transition",
  lastEvalNight: "last_eval_night",
  cooldownUntil: "cooldown_until",
  endpoints: "endpoints",
  lastError: "last_error",
  lastEval: "last_eval",
  lastEvalAt: "last_eval_at",
  pinProvider: "pin_provider",
  pinUntil: "pin_until"
};

function rowToState(row: Record<string, any>): FailoverState {
  const provider = String(row.active_provider ?? "external");
  const phase = String(row.phase ?? "idle");
  return {
    activeProvider: (provider === "A" || provider === "B" ? provider : "external") as Provider,
    modeOverride: parseMode(row.mode_override),
    activeSince: row.active_since ?? null,
    switchedUtcMonth: row.switched_utc_month ?? null,
    phase: (["stopping_source", "starting_target", "verifying", "rolling_back"].includes(phase) ? phase : "idle") as Phase,
    transition: (row.transition ?? null) as SwitchTransition | null,
    lastEvalNight: row.last_eval_night ?? null,
    cooldownUntil: row.cooldown_until ?? null,
    endpoints: (row.endpoints && typeof row.endpoints === "object" ? row.endpoints : {}) as Record<string, string>,
    lastError: row.last_error ?? null,
    lastEvalAt: row.last_eval_at ?? null,
    pinProvider: row.pin_provider === "A" || row.pin_provider === "B" ? row.pin_provider : null,
    pinUntil: row.pin_until ?? null
  };
}

export function createStore(db: Db, owner: string, now: () => Date = () => new Date()): StoreApi {
  const table = () => db.from("render_failover_state");

  return {
    async load() {
      const read = await table().select("*").eq("id", 1).maybeSingle();
      if (read.error) throw new Error(`Failover state unreadable: ${read.error.message}`);
      if (read.data) return rowToState(read.data);
      const created = await table().upsert({ id: 1 }, { onConflict: "id", ignoreDuplicates: true });
      if (created.error) throw new Error(`Failover state could not be created: ${created.error.message}`);
      const reread = await table().select("*").eq("id", 1).single();
      if (reread.error) throw new Error(`Failover state unreadable: ${reread.error.message}`);
      return rowToState(reread.data);
    },

    async save(patch) {
      const update: Record<string, unknown> = { updated_at: now().toISOString() };
      for (const [key, value] of Object.entries(patch)) {
        const column = COLUMN[key as keyof typeof COLUMN];
        if (column && value !== undefined) update[column] = value;
      }
      const result = await table().update(update).eq("id", 1).eq("lock_owner", owner).select("id");
      if (result.error) throw new Error(`Failover state not saved: ${result.error.message}`);
      if (!result.data?.length) throw new LockLostError("The failover lock was lost; another run owns the state now.");
    },

    async tryLock(ttlSeconds) {
      const at = now();
      const result = await table()
        .update({ lock_owner: owner, lock_until: new Date(at.getTime() + ttlSeconds * 1000).toISOString() })
        .eq("id", 1)
        .or(`lock_until.is.null,lock_until.lt.${at.toISOString()},lock_owner.eq.${owner}`)
        .select("id");
      if (result.error) throw new Error(`Failover lock failed: ${result.error.message}`);
      return (result.data?.length ?? 0) === 1;
    },

    async unlock() {
      await table().update({ lock_owner: null, lock_until: null }).eq("id", 1).eq("lock_owner", owner);
    },

    async event(kind, level, detail = {}) {
      const result = await db.from("render_failover_events").insert({ kind, level, detail, at: now().toISOString() });
      if (result?.error) console.error(`[render-failover] event "${kind}" not stored: ${result.error.message}`);
    }
  };
}

export type WorkerSettings = {
  token: string | null;
  url: string | null;
  connectionState: string | null;
  lastSeenAt: string | null;
};

export type PortalApi = {
  workerSettings(): Promise<WorkerSettings>;
  setWorkerUrl(url: string): Promise<void>;
};

/** Report Bot settings for the company: the worker token to hand the new worker and the URL to publish. */
export function createPortal(db: Db, companyId: string): PortalApi {
  return {
    async workerSettings() {
      const result = await db.from("report_bot_settings")
        .select("worker_token,worker_url,connection_state,last_worker_seen_at")
        .eq("company_id", companyId)
        .maybeSingle();
      if (result.error) throw new Error(`Report Bot settings unreadable: ${result.error.message}`);
      const row = result.data ?? {};
      return {
        token: row.worker_token ?? null,
        url: row.worker_url ?? null,
        connectionState: row.connection_state ?? null,
        lastSeenAt: row.last_worker_seen_at ?? null
      };
    },
    async setWorkerUrl(url) {
      const result = await db.from("report_bot_settings")
        .update({ worker_url: url, updated_at: new Date().toISOString() })
        .eq("company_id", companyId)
        .select("company_id");
      if (result.error) throw new Error(`Worker URL not saved: ${result.error.message}`);
      if (!result.data?.length) throw new Error("Report Bot settings row not found for the company.");
    }
  };
}

export type HealthResult = { reachable: boolean; ok: boolean; state: string | null };
export type HealthProbe = (baseUrl: string) => Promise<HealthResult>;

/** GET {url}/health. A suspended Render service answers 503, which counts as "not running". */
export const httpHealthProbe: HealthProbe = async (baseUrl) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/health`, { signal: controller.signal, headers: { accept: "application/json" } });
    const body = (await response.json().catch(() => null)) as { ok?: unknown; state?: unknown } | null;
    return { reachable: true, ok: response.ok && body?.ok === true, state: typeof body?.state === "string" ? body.state : null };
  } catch {
    return { reachable: false, ok: false, state: null };
  } finally {
    clearTimeout(timer);
  }
};
