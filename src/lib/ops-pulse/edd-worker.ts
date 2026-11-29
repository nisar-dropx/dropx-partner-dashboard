import { parseDotTotals, type DotTotals } from "./dot-metrics.ts";
export type EddBucketKey = "overdue" | "dueToday" | "dueTomorrow" | "future" | "unknown" | "held" | "returningToFc";

export type EddPackage = {
  trackingId: string;
  state: string | null;
  sourceDirection?: string | null;
  internalEAD: string | null;
  promisedDeliveryDate: string | null;
  estimatedArrivalTimeUTC: string | null;
  ead: string | null;
  bucket: EddBucketKey;
  minutesInState: number;
  lastScanBy: string | null;
  driverId: string | null;
  dspName: string | null;
  paymentMethod: string | null;
  city: string | null;
  postalCode: string | null;
  stateProvinceCode: string | null;
  orderingOrderId: string | null;
  shipOption: string | null;
  packageType: string | null;
  lockerName: string | null;
  /** Order amount INR (Ageing State × week pivot). */
  orderAmountInr?: number | null;
  /** PackageResults-style Ageing state label. */
  ageingState?: string | null;
  /** ISO week of promised delivery date (`week43`). */
  promisedWeek?: string | null;
  /** EDD-only ledger enrichment; never used by legacy Ageing/Performance. */
  driverName?: string | null;
  sourceAt?: string;
  sourceMissing?: boolean;
  verifiedAt?: string | null;
  verification?: import("./edd-verification").EddVerification | null;
  isAccessPoint?: boolean;
  summaryCheckedAt?: string;
  /** Actual per-package event clock, only when supplied by the summary source. */
  stateUpdatedAt?: string | null;
  observedStationCode?: string;
};

export type EddStationPayload = {
  status: string;
  stationCode: string;
  fetchedAt: string;
  todayYmd: string;
  window: { from: string; to: string };
  totalCount: number;
  buckets: Record<EddBucketKey, number>;
  byDate: Array<{ date: string; count: number }>;
  /** State × ISO week Sum of Order Amount — Ageing let.xlsx layout. */
  byStateWeekAmount?: Array<{ state: string; week: string; amount: number; count: number }>;
  packages: EddPackage[];
  sessionSource: string | null;
  accountKey: string | null;
};

/** GET result: either a cached snapshot, or nothing has ever been saved for this station yet. */
export type EddStationResult =
  | { status: "ok"; payload: EddStationPayload }
  | { status: "no_snapshot"; stationCode: string };

/** One row of the network overview table — station + its latest cached totals. */
export type EddNetworkStation = {
  stationCode: string;
  hasSnapshot: boolean;
  fetchedAt: string | null;
  totalCount: number;
  buckets: Record<EddBucketKey, number>;
};

export type EddNetworkRunStatus = {
  id: string;
  status: "running" | "completed" | "failed";
  stationsTotal: number;
  stationsDone: number;
  stationsOk: number;
  stationsFailed: number;
  startedAt: string;
  finishedAt: string | null;
};

export type EddNetworkPayload = {
  asOf: string;
  stations: EddNetworkStation[];
  run: EddNetworkRunStatus | null;
};

function normalizeRun(raw: unknown): EddNetworkRunStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  const status = String(entry.status ?? "");
  if (status !== "running" && status !== "completed" && status !== "failed") return null;
  return {
    id: String(entry.id ?? ""),
    status,
    stationsTotal: Number(entry.stationsTotal ?? 0) || 0,
    stationsDone: Number(entry.stationsDone ?? 0) || 0,
    stationsOk: Number(entry.stationsOk ?? 0) || 0,
    stationsFailed: Number(entry.stationsFailed ?? 0) || 0,
    startedAt: String(entry.startedAt ?? ""),
    finishedAt: entry.finishedAt == null ? null : String(entry.finishedAt)
  };
}

export class EddWorkerError extends Error {
  readonly code: string | null;
  constructor(message: string, options: { code?: string | null } = {}) {
    super(message);
    this.name = "EddWorkerError";
    this.code = options.code ?? null;
  }
}

function workerConfig() {
  const baseUrl = (process.env.EDD_WORKER_URL || "").trim().replace(/\/$/, "");
  const adminKey = (process.env.EDD_WORKER_ADMIN_KEY || "").trim();
  return { baseUrl, adminKey };
}

export function isEddWorkerConfigured() {
  const { baseUrl, adminKey } = workerConfig();
  return Boolean(baseUrl && adminKey);
}

function emptyBuckets(): Record<EddBucketKey, number> {
  return { overdue: 0, dueToday: 0, dueTomorrow: 0, future: 0, unknown: 0, held: 0, returningToFc: 0 };
}

function normalizeBuckets(raw: unknown): Record<EddBucketKey, number> {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const buckets = emptyBuckets();
  (Object.keys(buckets) as EddBucketKey[]).forEach((key) => {
    buckets[key] = Number(source[key] ?? 0) || 0;
  });
  return buckets;
}

function normalizePackage(raw: Record<string, unknown>): EddPackage {
  const bucket = String(raw.bucket ?? "unknown");
  const validBucket: EddBucketKey = ["overdue", "dueToday", "dueTomorrow", "future", "unknown", "held", "returningToFc"].includes(bucket)
    ? (bucket as EddBucketKey)
    : "unknown";
  return {
    trackingId: String(raw.trackingId ?? "").trim(),
    state: raw.state == null ? null : String(raw.state),
    sourceDirection: raw.sourceDirection == null ? null : String(raw.sourceDirection),
    summaryCheckedAt: typeof raw.summaryCheckedAt === "string" ? raw.summaryCheckedAt : undefined,
    stateUpdatedAt: typeof raw.stateUpdatedAt === "string" ? raw.stateUpdatedAt : null,
    internalEAD: raw.internalEAD == null ? null : String(raw.internalEAD),
    promisedDeliveryDate: raw.promisedDeliveryDate == null ? null : String(raw.promisedDeliveryDate),
    estimatedArrivalTimeUTC: raw.estimatedArrivalTimeUTC == null ? null : String(raw.estimatedArrivalTimeUTC),
    ead: raw.ead == null ? null : String(raw.ead),
    bucket: validBucket,
    minutesInState: Number(raw.minutesInState ?? 0) || 0,
    lastScanBy: raw.lastScanBy == null ? null : String(raw.lastScanBy),
    driverId: raw.driverId == null ? null : String(raw.driverId),
    dspName: raw.dspName == null ? null : String(raw.dspName),
    paymentMethod: raw.paymentMethod == null ? null : String(raw.paymentMethod),
    city: raw.city == null ? null : String(raw.city),
    postalCode: raw.postalCode == null ? null : String(raw.postalCode),
    stateProvinceCode: raw.stateProvinceCode == null ? null : String(raw.stateProvinceCode),
    orderingOrderId: raw.orderingOrderId == null ? null : String(raw.orderingOrderId),
    shipOption: raw.shipOption == null ? null : String(raw.shipOption),
    packageType: raw.packageType == null ? null : String(raw.packageType),
    lockerName: raw.lockerName == null ? null : String(raw.lockerName),
    orderAmountInr: raw.orderAmountInr == null ? null : Number(raw.orderAmountInr) || 0,
    ageingState: raw.ageingState == null ? null : String(raw.ageingState),
    promisedWeek: raw.promisedWeek == null ? null : String(raw.promisedWeek),
  };
}

function normalizeStateWeek(raw: unknown): Array<{ state: string; week: string; amount: number; count: number }> {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((row) => {
      const entry = (row ?? {}) as Record<string, unknown>;
      return {
        state: String(entry.state ?? "Unknown"),
        week: String(entry.week ?? "(blank)"),
        amount: Number(entry.amount ?? 0) || 0,
        count: Number(entry.count ?? 0) || 0,
      };
    })
    .filter((row) => row.state);
}

function normalizePayload(raw: Record<string, unknown>, stationCode: string): EddStationPayload {
  const packages = Array.isArray(raw.packages)
    ? raw.packages.map((row) => normalizePackage((row ?? {}) as Record<string, unknown>))
    : [];
  const byDate = Array.isArray(raw.byDate)
    ? raw.byDate
        .map((row) => {
          const entry = (row ?? {}) as Record<string, unknown>;
          return { date: String(entry.date ?? ""), count: Number(entry.count ?? 0) || 0 };
        })
        .filter((row) => row.date)
    : [];
  const windowRaw = raw.window && typeof raw.window === "object" ? (raw.window as Record<string, unknown>) : {};
  let byStateWeekAmount = normalizeStateWeek(raw.byStateWeekAmount);
  if (!byStateWeekAmount.length && packages.length) {
    const map = new Map<string, { state: string; week: string; amount: number; count: number }>();
    for (const pkg of packages) {
      const state = pkg.ageingState || pkg.state || "Unknown";
      const week = pkg.promisedWeek || "(blank)";
      const key = `${state}\t${week}`;
      const row = map.get(key) ?? { state, week, amount: 0, count: 0 };
      row.count += 1;
      row.amount += Number(pkg.orderAmountInr) || 0;
      map.set(key, row);
    }
    byStateWeekAmount = [...map.values()];
  }

  return {
    status: String(raw.status ?? "ok"),
    stationCode: String(raw.stationCode ?? stationCode).toUpperCase(),
    fetchedAt: String(raw.fetchedAt ?? ""),
    todayYmd: String(raw.todayYmd ?? ""),
    window: { from: String(windowRaw.from ?? ""), to: String(windowRaw.to ?? "") },
    totalCount: Number(raw.totalCount ?? packages.length) || packages.length,
    buckets: normalizeBuckets(raw.buckets),
    byDate,
    byStateWeekAmount,
    packages,
    sessionSource: raw.sessionSource == null ? null : String(raw.sessionSource),
    accountKey: raw.accountKey == null ? null : String(raw.accountKey)
  };
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

/**
 * Reads the cached EDD snapshot for a station — instant, no live Amazon
 * calls. amazon-edd-worker's full bulk-enrichment pass takes ~60-90s, far
 * too slow for a page load, so this only ever reads what the daily cron or
 * a manual "Refresh live" (see refreshEddStation) last saved.
 */
export async function fetchEddStation(params: { stationCode: string; timeoutMs?: number }): Promise<EddStationResult> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }

  const stationCode = params.stationCode.trim().toUpperCase();
  const url = new URL(`${baseUrl}/api/admin/executive/edd`);
  url.searchParams.set("stationCode", stationCode);

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(params.timeoutMs ?? 20000)
  });
  const raw = await readJson(response);

  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  if (raw.status === "no_snapshot") {
    return { status: "no_snapshot", stationCode };
  }
  return { status: "ok", payload: normalizePayload(raw, stationCode) };
}

/**
 * Network overview — every allowed station with its latest cached totals
 * (or hasSnapshot: false if it's never been refreshed). Always instant, this
 * is the EDD Dashboard's landing page, mirroring fetchCiaNetwork().
 */
export async function fetchEddNetwork(): Promise<EddNetworkPayload> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }

  const response = await fetch(`${baseUrl}/api/admin/executive/edd/network`, {
    method: "GET",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(20000)
  });
  const raw = await readJson(response);

  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }

  const stations = Array.isArray(raw.stations)
    ? raw.stations.map((row) => {
        const entry = (row ?? {}) as Record<string, unknown>;
        return {
          stationCode: String(entry.stationCode ?? "").toUpperCase(),
          hasSnapshot: Boolean(entry.hasSnapshot),
          fetchedAt: entry.fetchedAt == null ? null : String(entry.fetchedAt),
          totalCount: Number(entry.totalCount ?? 0) || 0,
          buckets: normalizeBuckets(entry.buckets)
        };
      })
    : [];

  return { asOf: String(raw.asOf ?? new Date().toISOString()), stations, run: normalizeRun(raw.run) };
}

/**
 * Starts (or reports the progress of) a network-wide background sweep —
 * idempotent, since the worker leaves an already-running sweep alone. The
 * sweep advances one station roughly every minute (the per-minute cron), so
 * this never blocks: it just kicks the sweep off and hands back its status.
 */
export async function refreshAllEddNetwork(): Promise<EddNetworkRunStatus | null> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }

  const response = await fetch(`${baseUrl}/api/admin/executive/edd/network/refresh-all`, {
    method: "POST",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(20000)
  });
  const raw = await readJson(response);

  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  return normalizeRun(raw.run);
}

/**
 * Triggers the slow (~60-90s) live pull + bulk enrichment for one station
 * and saves it as the new cached snapshot — what the dashboard's manual
 * "Refresh live" button calls.
 */
export async function refreshEddStation(params: { stationCode: string; timeoutMs?: number }): Promise<EddStationPayload> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }

  const stationCode = params.stationCode.trim().toUpperCase();
  const url = new URL(`${baseUrl}/api/admin/executive/edd/refresh`);
  url.searchParams.set("stationCode", stationCode);

  const response = await fetch(url.toString(), {
    method: "POST",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(params.timeoutMs ?? 170000)
  });
  const raw = await readJson(response);

  if (!response.ok || raw.status !== "ok") {
    const error = raw.error;
    const message = typeof error === "string" ? error
      : error && typeof error === "object" && typeof (error as Record<string, unknown>).message === "string"
        ? String((error as Record<string, unknown>).message)
        : `EDD refresh failed (HTTP ${response.status}). The previous snapshot has been retained.`;
    throw new EddWorkerError(message, {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  return normalizePayload(raw, stationCode);
}

/** One package's role in a performance snapshot — enough to build the "By associate" driver breakdown. Only ever populated for today's snapshot. */
export type EddPerformancePackage = {
  trackingId: string;
  state: string | null;
  sourceDirection?: string | null;
  bucket: "delivered" | "returned" | "held" | "yetToDispatch";
  driverId: string | null;
  driverName: string | null;
  /** True when this "driver" is actually a locker/store access point, not a person — see amazon-edd-worker's eddPerformanceSnapshot.ts. */
  isAccessPoint: boolean;
  paymentMethod: string | null;
  city: string | null;
  orderingOrderId: string | null;
};

/** Assigned / delivered / returned / held for one station, always "today" (IST) — see the worker's PERFORMANCE_* config for exactly what counts as each bucket. */
/**
 * `assigned` is packages actually dispatched to a driver or store —
 * delivered + returned + held — and deliberately excludes `yetToDispatch`
 * (packages still sitting at the station with no driver/store attached,
 * e.g. just INDUCTED): those haven't started a delivery attempt, so
 * folding them into "assigned" would understate the real delivery
 * percentage. See amazon-edd-worker's PerformancePayload for the full
 * rationale — this mirrors that type exactly.
 */
export type EddPerformancePayload = {
  stationCode: string;
  window: { from: string; to: string };
  fetchedAt: string;
  assigned: number;
  delivered: number;
  returned: number;
  held: number;
  yetToDispatch: number;
  deliveredPct: number;
  returnedPct: number;
  heldPct: number;
  packages: EddPerformancePackage[];
};

/** One archived day for the "By date" / "Day-wise ledger" views — aggregate only, no per-package detail. */
export type EddPerformanceDailyRow = {
  stationCode: string;
  date: string;
  assigned: number;
  delivered: number;
  returned: number;
  held: number;
  yetToDispatch: number;
  deliveredPct: number;
  returnedPct: number;
  heldPct: number;
  updatedAt: string;
};

/** GET result: either a cached snapshot, or nothing has ever been saved for this station yet today. */
export type EddPerformanceResult =
  | { status: "ok"; payload: EddPerformancePayload }
  | { status: "no_snapshot"; stationCode: string };

export type EddPerformanceNetworkStation = {
  stationCode: string;
  hasSnapshot: boolean;
  fetchedAt: string | null;
  assigned: number;
  delivered: number;
  returned: number;
  held: number;
  yetToDispatch: number;
  deliveredPct: number;
  returnedPct: number;
  heldPct: number;
};

export type EddPerformanceNetworkPayload = {
  asOf: string;
  stations: EddPerformanceNetworkStation[];
  run: EddNetworkRunStatus | null;
};

function normalizePerformancePackage(raw: Record<string, unknown>): EddPerformancePackage {
  const bucket = String(raw.bucket ?? "held");
  const validBucket: EddPerformancePackage["bucket"] = ["delivered", "returned", "held", "yetToDispatch"].includes(bucket)
    ? (bucket as EddPerformancePackage["bucket"])
    : "held";
  return {
    trackingId: String(raw.trackingId ?? "").trim(),
    state: raw.state == null ? null : String(raw.state),
    sourceDirection: raw.sourceDirection == null ? null : String(raw.sourceDirection),
    bucket: validBucket,
    driverId: raw.driverId == null ? null : String(raw.driverId),
    driverName: raw.driverName == null ? null : String(raw.driverName),
    isAccessPoint: Boolean(raw.isAccessPoint),
    paymentMethod: raw.paymentMethod == null ? null : String(raw.paymentMethod),
    city: raw.city == null ? null : String(raw.city),
    orderingOrderId: raw.orderingOrderId == null ? null : String(raw.orderingOrderId)
  };
}

function normalizePerformancePayload(raw: Record<string, unknown>, stationCode: string): EddPerformancePayload {
  const windowRaw = raw.window && typeof raw.window === "object" ? (raw.window as Record<string, unknown>) : {};
  const packages = Array.isArray(raw.packages)
    ? raw.packages.map((row) => normalizePerformancePackage((row ?? {}) as Record<string, unknown>))
    : [];
  return {
    stationCode: String(raw.stationCode ?? stationCode).toUpperCase(),
    window: { from: String(windowRaw.from ?? ""), to: String(windowRaw.to ?? "") },
    fetchedAt: String(raw.fetchedAt ?? ""),
    assigned: Number(raw.assigned ?? 0) || 0,
    delivered: Number(raw.delivered ?? 0) || 0,
    returned: Number(raw.returned ?? 0) || 0,
    held: Number(raw.held ?? 0) || 0,
    yetToDispatch: Number(raw.yetToDispatch ?? 0) || 0,
    deliveredPct: Number(raw.deliveredPct ?? 0) || 0,
    returnedPct: Number(raw.returnedPct ?? 0) || 0,
    heldPct: Number(raw.heldPct ?? 0) || 0,
    packages
  };
}

/** Reads today's cached performance snapshot for a station — instant, no live Amazon calls. Kept current by the 15-minute sweep and refreshEddPerformanceStation. */
export async function fetchEddPerformanceStation(params: { stationCode: string; timeoutMs?: number }): Promise<EddPerformanceResult> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }

  const stationCode = params.stationCode.trim().toUpperCase();
  const url = new URL(`${baseUrl}/api/admin/executive/edd/performance`);
  url.searchParams.set("stationCode", stationCode);

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(params.timeoutMs ?? 20000)
  });
  const raw = await readJson(response);

  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  if (raw.status === "no_snapshot") {
    return { status: "no_snapshot", stationCode };
  }
  return { status: "ok", payload: normalizePerformancePayload(raw, stationCode) };
}

/** Recomputes and saves today's performance snapshot for one station — the dashboard's per-station "Refresh" button. */
export async function refreshEddPerformanceStation(params: { stationCode: string }): Promise<EddPerformancePayload> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }

  const stationCode = params.stationCode.trim().toUpperCase();
  const url = new URL(`${baseUrl}/api/admin/executive/edd/performance/refresh`);
  url.searchParams.set("stationCode", stationCode);

  const response = await fetch(url.toString(), {
    method: "POST",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(30000)
  });
  const raw = await readJson(response);

  if (!response.ok || raw.status !== "ok") {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  return normalizePerformancePayload(raw, stationCode);
}

/** Every allowed station's latest cached performance snapshot, plus the active sweep's progress if one is running. Always instant. */
export async function fetchEddPerformanceNetwork(): Promise<EddPerformanceNetworkPayload> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }

  const response = await fetch(`${baseUrl}/api/admin/executive/edd/performance/network`, {
    method: "GET",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(20000)
  });
  const raw = await readJson(response);

  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }

  const stations = Array.isArray(raw.stations)
    ? raw.stations.map((row) => {
        const entry = (row ?? {}) as Record<string, unknown>;
        return {
          stationCode: String(entry.stationCode ?? "").toUpperCase(),
          hasSnapshot: Boolean(entry.hasSnapshot),
          fetchedAt: entry.fetchedAt == null ? null : String(entry.fetchedAt),
          assigned: Number(entry.assigned ?? 0) || 0,
          delivered: Number(entry.delivered ?? 0) || 0,
          returned: Number(entry.returned ?? 0) || 0,
          held: Number(entry.held ?? 0) || 0,
          yetToDispatch: Number(entry.yetToDispatch ?? 0) || 0,
          deliveredPct: Number(entry.deliveredPct ?? 0) || 0,
          returnedPct: Number(entry.returnedPct ?? 0) || 0,
          heldPct: Number(entry.heldPct ?? 0) || 0
        };
      })
    : [];

  return { asOf: String(raw.asOf ?? new Date().toISOString()), stations, run: normalizeRun(raw.run) };
}

/** Starts (or reports the progress of) a network-wide performance sweep — idempotent, runs in the background on the worker side. */
export async function refreshAllEddPerformanceNetwork(): Promise<EddNetworkRunStatus | null> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }

  const response = await fetch(`${baseUrl}/api/admin/executive/edd/performance/network/refresh-all`, {
    method: "POST",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(20000)
  });
  const raw = await readJson(response);

  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  return normalizeRun(raw.run);
}

/** The worker's own recognized station codes (its ALLOWED_STATIONS) — used to filter out master-data rows that aren't real Amazon-tracked stations. Public, unauthenticated. */
export async function fetchEddAllowedStations(): Promise<Set<string>> {
  const { baseUrl } = workerConfig();
  if (!baseUrl) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL.");
  }

  const response = await fetch(`${baseUrl}/api/stations`, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(10000)
  });
  const raw = await readJson(response);
  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`));
  }
  const stations = Array.isArray(raw.stations) ? raw.stations.map((code) => String(code).trim().toUpperCase()) : [];
  return new Set(stations);
}

/**
 * The day-over-day archive for one station — aggregate assigned/delivered/
 * returned/held per day, no per-package detail (only "today" ever has
 * that). Starts empty and fills in one real day at a time from whenever
 * the sweep/refresh started running against this station.
 */
export async function fetchEddPerformanceDaily(params: { stationCode: string; days?: number }): Promise<EddPerformanceDailyRow[]> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }

  const stationCode = params.stationCode.trim().toUpperCase();
  const url = new URL(`${baseUrl}/api/admin/executive/edd/performance/daily`);
  url.searchParams.set("stationCode", stationCode);
  if (params.days) url.searchParams.set("days", String(params.days));

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(20000)
  });
  const raw = await readJson(response);

  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }

  const rows = Array.isArray(raw.days) ? raw.days : [];
  return rows.map((row) => normalizePerformanceDailyRow((row ?? {}) as Record<string, unknown>, stationCode));
}

function normalizePerformanceDailyRow(entry: Record<string, unknown>, stationCode: string): EddPerformanceDailyRow {
  return {
    stationCode: String(entry.stationCode ?? stationCode).toUpperCase(),
    date: String(entry.date ?? ""),
    assigned: Number(entry.assigned ?? 0) || 0,
    delivered: Number(entry.delivered ?? 0) || 0,
    returned: Number(entry.returned ?? 0) || 0,
    held: Number(entry.held ?? 0) || 0,
    yetToDispatch: Number(entry.yetToDispatch ?? 0) || 0,
    deliveredPct: Number(entry.deliveredPct ?? 0) || 0,
    returnedPct: Number(entry.returnedPct ?? 0) || 0,
    heldPct: Number(entry.heldPct ?? 0) || 0,
    updatedAt: String(entry.updatedAt ?? "")
  };
}

/**
 * Pulls one specific past day live from Amazon and archives it — used when
 * "By date" picks a day the archive doesn't have yet (today is never
 * backfilled this way; it's always tracked live instead).
 */
export async function backfillEddPerformanceDay(params: { stationCode: string; date: string }): Promise<EddPerformanceDailyRow> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }

  const stationCode = params.stationCode.trim().toUpperCase();
  const url = new URL(`${baseUrl}/api/admin/executive/edd/performance/backfill-day`);
  url.searchParams.set("stationCode", stationCode);
  url.searchParams.set("date", params.date);

  const response = await fetch(url.toString(), {
    method: "POST",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(60000)
  });
  const raw = await readJson(response);

  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  return normalizePerformanceDailyRow((raw.day ?? {}) as Record<string, unknown>, stationCode);
}

export type EddPerformanceBackfillStatus = { status: "started"; stationCode: string; days: number };

/**
 * Kicks off a background backfill of the last `days` calendar days for one
 * station — "download all the monthly data" for the Day-wise ledger.
 * Returns immediately; poll fetchEddPerformanceDaily for the same station
 * to watch days fill in.
 */
export async function backfillEddPerformanceHistory(params: { stationCode: string; days?: number }): Promise<EddPerformanceBackfillStatus> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }

  const stationCode = params.stationCode.trim().toUpperCase();
  const url = new URL(`${baseUrl}/api/admin/executive/edd/performance/backfill`);
  url.searchParams.set("stationCode", stationCode);
  if (params.days) url.searchParams.set("days", String(params.days));

  const response = await fetch(url.toString(), {
    method: "POST",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(20000)
  });
  const raw = await readJson(response);

  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  return { status: "started", stationCode: String(raw.stationCode ?? stationCode).toUpperCase(), days: Number(raw.days ?? params.days ?? 30) };
}

export type LoadFlashHourlyPoint = {
  hour: number;
  at: string;
  totalLoad: number;
  eddToday: number;
  outOnRoad: number;
  delivered: number;
  returnsToday: number;
  pickupsAssigned: number;
  pickupsSuccess: number;
};

export type LoadFlashStation = {
  stationCode: string;
  hasSnapshot: boolean;
  fetchedAt: string | null;
  businessDate: string;
  inducted: number;
  retained: number;
  totalLoad: number;
  eddPast: number;
  eddToday: number;
  eddFuture: number;
  outOnRoad: number;
  deliveredLive: number;
  returnsToday: number;
  pickupsAssigned: number;
  pickupsSuccess: number;
  morningLoad: number | null;
  cohortDelivered: number;
  deliveredPct: number;
  pickupPct: number;
  historyDone: boolean;
  /** This station's own hourly checks, so a cluster or station view can chart just its scope. */
  hourly: LoadFlashHourlyPoint[];
};

export type LoadFlashNetworkPayload = {
  asOf: string;
  businessDate: string;
  dates: string[];
  hourly: LoadFlashHourlyPoint[];
  stations: LoadFlashStation[];
  run: EddNetworkRunStatus | null;
};

function num(value: unknown) {
  return Number(value ?? 0) || 0;
}

function normalizeLoadFlashHourly(value: unknown): LoadFlashHourlyPoint[] {
  if (!Array.isArray(value)) return [];
  return value.map((row) => {
    const point = (row ?? {}) as Record<string, unknown>;
    return {
      hour: num(point.hour),
      at: String(point.at ?? ""),
      totalLoad: num(point.totalLoad),
      eddToday: num(point.eddToday),
      outOnRoad: num(point.outOnRoad),
      delivered: num(point.delivered),
      returnsToday: num(point.returnsToday),
      pickupsAssigned: num(point.pickupsAssigned),
      pickupsSuccess: num(point.pickupsSuccess)
    };
  });
}

function normalizeLoadFlashStation(raw: Record<string, unknown>): LoadFlashStation {
  return {
    stationCode: String(raw.stationCode ?? "").toUpperCase(),
    hasSnapshot: Boolean(raw.hasSnapshot),
    fetchedAt: raw.fetchedAt == null ? null : String(raw.fetchedAt),
    businessDate: String(raw.businessDate ?? ""),
    inducted: num(raw.inducted),
    retained: num(raw.retained),
    totalLoad: num(raw.totalLoad),
    eddPast: num(raw.eddPast),
    eddToday: num(raw.eddToday),
    eddFuture: num(raw.eddFuture),
    outOnRoad: num(raw.outOnRoad),
    deliveredLive: num(raw.deliveredLive),
    returnsToday: num(raw.returnsToday),
    pickupsAssigned: num(raw.pickupsAssigned),
    pickupsSuccess: num(raw.pickupsSuccess),
    morningLoad: raw.morningLoad == null ? null : num(raw.morningLoad),
    cohortDelivered: num(raw.cohortDelivered),
    deliveredPct: num(raw.deliveredPct),
    pickupPct: num(raw.pickupPct),
    historyDone: Boolean(raw.historyDone),
    hourly: normalizeLoadFlashHourly(raw.hourly)
  };
}

export async function fetchLoadFlashNetwork(date?: string): Promise<LoadFlashNetworkPayload> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }
  const url = new URL(`${baseUrl}/api/admin/executive/edd/load-flash/network`);
  if (date) url.searchParams.set("date", date);
  const response = await fetch(url.toString(), {
    method: "GET",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(20000)
  });
  const raw = await readJson(response);
  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  const stations = Array.isArray(raw.stations)
    ? raw.stations.map((row) => normalizeLoadFlashStation((row ?? {}) as Record<string, unknown>))
    : [];
  const hourly = normalizeLoadFlashHourly(raw.hourly);
  return {
    asOf: String(raw.asOf ?? new Date().toISOString()),
    businessDate: String(raw.businessDate ?? date ?? ""),
    dates: Array.isArray(raw.dates) ? raw.dates.map((item) => String(item).slice(0, 10)) : [],
    hourly,
    stations,
    run: normalizeRun(raw.run)
  };
}

export async function refreshLoadFlashNetwork(): Promise<EddNetworkRunStatus | null> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }
  const response = await fetch(`${baseUrl}/api/admin/executive/edd/load-flash/network/refresh-all`, {
    method: "POST",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    // Kick-off only — worker continues the sweep asynchronously.
    signal: AbortSignal.timeout(45000)
  });
  const raw = await readJson(response);
  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  return normalizeRun(raw.run);
}

/** Advance the sweep while Ops Live is open, instead of waiting for the next minute. */
export async function continueLoadFlashNetwork(): Promise<{ run: EddNetworkRunStatus | null; advanced: boolean; busy: boolean }> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }
  const response = await fetch(`${baseUrl}/api/admin/executive/edd/load-flash/network/continue`, {
    method: "POST",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(45000)
  });
  const raw = await readJson(response);
  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  return { run: normalizeRun(raw.run), advanced: Boolean(raw.advanced), busy: Boolean(raw.busy) };
}

export type LoadFlashTrackingRow = {
  stationCode: string;
  trackingId: string;
  bucket: string;
  state: string;
  edd: string;
  morning: boolean;
  delivered: boolean;
  /** Amazon driver ID, or the access-point ID for a store/locker delivery. Empty when Amazon recorded neither. */
  driverId: string;
  driverName: string;
  isAccessPoint: boolean;
  /** Amazon shipOption — Premium / Standard DOT filters. */
  shipOption: string;
  dotDispatched?: boolean;
  dotAtStation?: boolean;
  shipmentValue?:number;
  paymentMethod?:string;
  firstSeenAt?:string;
  inductedAt?:string;
  rtsValue?: number | null;
  lastUpdatedAt?: string;
  rtsReason?: string;
  rtsAgeDays?: number;

};

/**
 * Tracking IDs with their driver, for the workbooks and the station
 * drill-down. Kept off the page payload. `stations` narrows the worker's
 * read; callers must still filter the result to the viewer's own stations,
 * because an older worker ignores the parameter and returns every station.
 */
export type LoadFlashBoardDa = {
  driverId: string;
  driverName: string;
  delivered: number;
  failed: number;
  rejected: number;
  oor: number;
  other?: number;
  total: number;
  dsrPct: number;
};

export type LoadFlashAgeingCell = { count: number; amount: number };

export type LoadFlashBoardPayload = {
  eddByDate: Record<string, number>;
  cReturn: Record<string, number>;
  cReturnTotal: number;
  pickupDone: number;
  pickupDonePct: number;
  daDsr: LoadFlashBoardDa[];
  zeroDeliveries: number;
  daDsrPremium: LoadFlashBoardDa[];
  zeroDeliveriesPremium: number;
  daDsrStandard: LoadFlashBoardDa[];
  zeroDeliveriesStandard: number;
  dsrFrozenAt: string | null;
  dsrHistoryPending?: number;
  stationInventoryVersion?: number;
  physicalInventoryCount?: number;
  highValueVersion?: number;
  historyUpdatedAt?: string;
  rtsVersion?: number;
  hfrVersion?: number;
  hfrCount?: number;
  dotVersion?: number;
  dotMetadataPending?: number;
  dotPremium?: DotTotals;
  dotStandard?: DotTotals;
  daDsrSwa?: LoadFlashBoardDa[];
  ageingByDay: Record<string, LoadFlashAgeingCell>;
  ageingByWeek: Record<string, LoadFlashAgeingCell>;
  ageingByStateWeek: Record<string, Record<string, LoadFlashAgeingCell>>;
};

export type LoadFlashBoardStation = {
  stationCode: string;
  hasSnapshot: boolean;
  fetchedAt: string | null;
  businessDate: string;
  board: LoadFlashBoardPayload;
};

export type LoadFlashBoardNetwork = {
  asOf: string;
  /** When the latest Refresh run started (in-place pull). */
  refreshStartedAt: string | null;
  /** When the main Refresh pull window finished (retries may still follow). */
  refreshFinishedAt: string | null;
  /** True while a shared Refresh (any user / cron) is still pulling stations. */
  refreshRunning?: boolean;
  refreshDone?: number;
  refreshFailed?: number;
  /** Named leftovers for Ops banner (retrying vs not updated). */
  refreshFailedStations?: Array<{
    stationCode: string;
    attempts: number;
    retrying: boolean;
    reason: string;
  }>;
  /** Stations pulled from Amazon / staged on the worker (may lead saved). */
  refreshPulled?: number;
  refreshTotal?: number;
  /** Who started the shared run — `ui` click or hourly `cron`. */
  refreshOwner?: "ui" | "cron" | null;
  businessDate: string;
  dates: string[];
  stations: LoadFlashBoardStation[];
  run: EddNetworkRunStatus | null;
};

function emptyAgeingCell(): LoadFlashAgeingCell {
  return { count: 0, amount: 0 };
}

function parseAgeingCell(value: unknown): LoadFlashAgeingCell {
  if (!value || typeof value !== "object" || Array.isArray(value)) return emptyAgeingCell();
  const row = value as Record<string, unknown>;
  return {
    count: Math.max(0, Number(row.count) || 0),
    amount: Math.round((Math.max(0, Number(row.amount) || 0) + Number.EPSILON) * 100) / 100,
  };
}

function emptyLoadFlashBoard(): LoadFlashBoardPayload {
  return {
    eddByDate: {},
    cReturn: {},
    cReturnTotal: 0,
    pickupDone: 0,
    pickupDonePct: 0,
    daDsr: [],
    zeroDeliveries: 0,
    daDsrPremium: [],
    zeroDeliveriesPremium: 0,
    daDsrStandard: [],
    zeroDeliveriesStandard: 0,
    dsrFrozenAt: null,
    ageingByDay: {},
    ageingByWeek: {},
    ageingByStateWeek: {},
  };
}

function parseLoadFlashDaList(value: unknown): LoadFlashBoardDa[] {
  const daDsr: LoadFlashBoardDa[] = [];
  if (!Array.isArray(value)) return daDsr;
  for (const item of value) {
    const da = (item ?? {}) as Record<string, unknown>;
    const total = Number(da.total) || 0;
    const delivered = Number(da.delivered) || 0;
    if (total <= 0) continue;
    daDsr.push({
      driverId: String(da.driverId ?? "").trim() || "(no DA)",
      driverName: String(da.driverName ?? "").trim(),
      delivered,
      failed: Number(da.failed) || 0,
      rejected: Number(da.rejected) || 0,
      oor: Number(da.oor) || 0,
      other: Number(da.other) || 0,
      total,
      dsrPct: total > 0 ? (delivered / total) * 100 : 0,
    });
  }
  return daDsr;
}

function normalizeLoadFlashBoard(raw: unknown): LoadFlashBoardPayload {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyLoadFlashBoard();
  const row = raw as Record<string, unknown>;
  const eddByDate: Record<string, number> = {};
  if (row.eddByDate && typeof row.eddByDate === "object" && !Array.isArray(row.eddByDate)) {
    for (const [date, count] of Object.entries(row.eddByDate as Record<string, unknown>)) {
      const key = String(date).slice(0, 10);
      const n = Number(count) || 0;
      if (/^\d{4}-\d{2}-\d{2}$/.test(key) && n > 0) eddByDate[key] = n;
    }
  }
  const cReturn: Record<string, number> = {};
  if (row.cReturn && typeof row.cReturn === "object" && !Array.isArray(row.cReturn)) {
    for (const [state, count] of Object.entries(row.cReturn as Record<string, unknown>)) {
      const key = String(state || "").trim().toUpperCase();
      const n = Number(count) || 0;
      if (key && n > 0) cReturn[key] = n;
    }
  }
  const daDsr = parseLoadFlashDaList(row.daDsr);
  const daDsrPremium = parseLoadFlashDaList(row.daDsrPremium);
  const daDsrStandard = parseLoadFlashDaList(row.daDsrStandard);
  const ageingByDay: Record<string, LoadFlashAgeingCell> = {};
  if (row.ageingByDay && typeof row.ageingByDay === "object" && !Array.isArray(row.ageingByDay)) {
    for (const [key, cell] of Object.entries(row.ageingByDay as Record<string, unknown>)) {
      ageingByDay[key] = parseAgeingCell(cell);
    }
  }
  const ageingByWeek: Record<string, LoadFlashAgeingCell> = {};
  if (row.ageingByWeek && typeof row.ageingByWeek === "object" && !Array.isArray(row.ageingByWeek)) {
    for (const [key, cell] of Object.entries(row.ageingByWeek as Record<string, unknown>)) {
      const parsed = parseAgeingCell(cell);
      if (parsed.count > 0 || parsed.amount > 0) ageingByWeek[key] = parsed;
    }
  }
  const ageingByStateWeek: Record<string, Record<string, LoadFlashAgeingCell>> = {};
  if (row.ageingByStateWeek && typeof row.ageingByStateWeek === "object" && !Array.isArray(row.ageingByStateWeek)) {
    for (const [state, weeks] of Object.entries(row.ageingByStateWeek as Record<string, unknown>)) {
      if (!weeks || typeof weeks !== "object" || Array.isArray(weeks)) continue;
      const stateKey = String(state || "").trim() || "(blank)";
      const weekMap: Record<string, LoadFlashAgeingCell> = {};
      for (const [week, cell] of Object.entries(weeks as Record<string, unknown>)) {
        const key = String(week || "").trim() || "(blank)";
        if (typeof cell === "number") {
          const amount = Math.round((Math.max(0, cell) + Number.EPSILON) * 100) / 100;
          if (amount > 0) weekMap[key] = { count: 0, amount };
          continue;
        }
        const parsed = parseAgeingCell(cell);
        if (parsed.count > 0 || parsed.amount > 0) weekMap[key] = parsed;
      }
      if (Object.keys(weekMap).length) ageingByStateWeek[stateKey] = weekMap;
    }
  }
  const cReturnTotal = Number(row.cReturnTotal ?? Object.values(cReturn).reduce((a, b) => a + b, 0)) || 0;
  const pickupDone = Number(row.pickupDone ?? cReturn.PICKUP_DONE ?? 0) || 0;
  return {
    eddByDate,
    cReturn,
    cReturnTotal,
    pickupDone,
    pickupDonePct: cReturnTotal > 0 ? (pickupDone / cReturnTotal) * 100 : 0,
    daDsr,
    zeroDeliveries: Number(row.zeroDeliveries ?? daDsr.filter((d) => d.delivered === 0).length) || 0,
    daDsrPremium,
    zeroDeliveriesPremium: Number(row.zeroDeliveriesPremium ?? daDsrPremium.filter((d) => d.delivered === 0).length) || 0,
    daDsrSwa: parseLoadFlashDaList(row.daDsrSwa),
    ...(Number(row.rtsVersion) === 1 ? {rtsVersion: 1} : {}),
    ...(Number(row.hfrVersion) === 1 ? { hfrVersion: 1, hfrCount: Math.max(0, Number(row.hfrCount) || 0) } : {}),
    ...(Number(row.dotVersion) === 1 ? { dotVersion: 1, dotMetadataPending: Number(row.dotMetadataPending) || 0, dotPremium: parseDotTotals(row.dotPremium), dotStandard: parseDotTotals(row.dotStandard) } : {}),
    daDsrStandard,
    zeroDeliveriesStandard: Number(row.zeroDeliveriesStandard ?? daDsrStandard.filter((d) => d.delivered === 0).length) || 0,
    dsrFrozenAt: String(row.dsrFrozenAt ?? "").trim() || null,
    dsrHistoryPending: Number(row.dsrHistoryPending) || 0,
    historyUpdatedAt: typeof row.historyUpdatedAt === "string" ? row.historyUpdatedAt : undefined,
    highValueVersion:Number(row.highValueVersion)||0,
    physicalInventoryCount: typeof row.physicalInventoryCount === 'number' && Number.isInteger(row.physicalInventoryCount) && row.physicalInventoryCount >= 0 ? row.physicalInventoryCount : undefined,
    stationInventoryVersion: [0, 1, 2].includes(Number(row.stationInventoryVersion)) ? Number(row.stationInventoryVersion) : undefined,
    ageingByDay,
    ageingByWeek,
    ageingByStateWeek,
  };
}

export type LoadFlashBoardBackfill = {
  days: number;
  advanced: number;
  nextIndex: number;
  total: number;
  done: boolean;
  /** Station codes that failed this tick (for end-of-run retry passes). */
  failed: string[];
  /** Set when this call stamped a new Refresh run (no wipe — in-place updates). */
  reset?: boolean;
  cleared?: number;
  /** Another user/cron already owns the shared Refresh — watch, don't start another. */
  alreadyRunning?: boolean;
  busy?: boolean;
  running?: boolean;
  startedAt?: string;
  /** Board tick deferred while Ops Live owns Amazon. */
  deferredReason?: string;
};

function workerFetchErrorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error || fallback);
  if (/fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|network|socket/i.test(message)) {
    return "Worker connection dropped. Click Refresh again — the run will resume from the last packet.";
  }
  return message || fallback;
}

/** Walk selected-date Station board Amazon pulls (continue with nextIndex until done). */
export async function backfillLoadFlashBoard(opts?: {
  days?: number;
  startIndex?: number;
  date?: string;
  /** Parallel stations per tick (worker clamps 1–4). */
  concurrency?: number;
  /** Explicit failure list for end-of-run retry passes (station codes). */
  retryJobs?: string[];
  /** Filtered Station board pull — concurrent packets for these codes only. */
  stations?: string[];
  /** Stamp Refresh start meta before pulling (keeps prior board data). */
  reset?: boolean;
}): Promise<LoadFlashBoardBackfill> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }
  const url = new URL(`${baseUrl}/api/admin/executive/edd/load-flash/board/backfill`);
  // Refresh always pulls the selected business date only.
  url.searchParams.set("days", "1");
  if (opts?.startIndex != null && Number.isFinite(opts.startIndex)) {
    url.searchParams.set("startIndex", String(Math.max(0, opts.startIndex)));
  }
  if (opts?.date) url.searchParams.set("date", opts.date);
  if (opts?.concurrency) url.searchParams.set("concurrency", String(opts.concurrency));
  if (opts?.retryJobs?.length) url.searchParams.set("retryJobs", opts.retryJobs.join(","));
  if (opts?.stations?.length) url.searchParams.set("stations", opts.stations.join(","));
  if (opts?.reset) url.searchParams.set("reset", "1");
  let response: Response;
  try {
    response = await fetch(url.toString(), {
      method: "POST",
      headers: { "x-admin-key": adminKey, Accept: "application/json" },
      cache: "no-store",
      // Concurrent packet; wall clock ≈ slowest station in the batch (Ageing-heavy).
      signal: AbortSignal.timeout(120000)
    });
  } catch (error) {
    throw new EddWorkerError(workerFetchErrorMessage(error, "Unable to backfill the station board."));
  }
  const raw = await readJson(response);
  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  const failed = Array.isArray(raw.failed)
    ? raw.failed.map((item) => String(item || "").trim()).filter(Boolean)
    : [];
  return {
    days: Number(raw.days ?? 1) || 1,
    advanced: Number(raw.advanced ?? 0) || 0,
    nextIndex: Number(raw.nextIndex ?? 0) || 0,
    total: Number(raw.total ?? 0) || 0,
    done: Boolean(raw.done),
    failed,
    reset: Boolean(raw.reset),
    cleared: raw.cleared == null ? undefined : Number(raw.cleared) || 0,
    alreadyRunning: Boolean(raw.alreadyRunning),
    busy: Boolean(raw.busy),
    running: Boolean(raw.running),
    startedAt: raw.startedAt == null ? undefined : String(raw.startedAt),
    deferredReason: raw.deferredReason == null ? undefined : String(raw.deferredReason),
  };
}

/** Station board (EDD / C-Return / Zero deliveries) — same hourly Ops Live cron store. */
export async function fetchLoadFlashBoard(date?: string, stations?: string[]): Promise<LoadFlashBoardNetwork> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }
  const url = new URL(`${baseUrl}/api/admin/executive/edd/load-flash/board`);
  if (date) url.searchParams.set("date", date);
  if (stations?.length) url.searchParams.set("stations", stations.join(","));
  const response = await fetch(url.toString(), {
    method: "GET",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(55000)
  });
  const raw = await readJson(response);
  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  const list = Array.isArray(raw.stations) ? raw.stations : [];
  const startedRaw = raw.refreshStartedAt == null ? null : String(raw.refreshStartedAt);
  const finishedRaw = raw.refreshFinishedAt == null ? null : String(raw.refreshFinishedAt);
  return {
    asOf: String(raw.asOf ?? new Date().toISOString()),
    refreshStartedAt:
      startedRaw && !Number.isNaN(Date.parse(startedRaw)) ? startedRaw : null,
    refreshFinishedAt:
      finishedRaw && !Number.isNaN(Date.parse(finishedRaw)) ? finishedRaw : null,
    refreshRunning: Boolean(raw.refreshRunning),
    refreshDone: Math.max(0, Number(raw.refreshDone) || 0),
    refreshFailed: Math.max(0, Number(raw.refreshFailed) || 0),
    refreshFailedStations: Array.isArray(raw.refreshFailedStations)
      ? raw.refreshFailedStations
          .map((item) => {
            const row = (item ?? {}) as Record<string, unknown>;
            const stationCode = String(row.stationCode ?? "").toUpperCase().trim();
            if (!stationCode) return null;
            return {
              stationCode,
              attempts: Math.max(0, Number(row.attempts) || 0),
              retrying: Boolean(row.retrying),
              reason: String(row.reason ?? "").trim() || "Amazon pull incomplete",
            };
          })
          .filter((row): row is { stationCode: string; attempts: number; retrying: boolean; reason: string } => Boolean(row))
      : undefined,
    refreshPulled: Math.max(0, Number(raw.refreshPulled ?? raw.refreshDone) || 0),
    refreshTotal: Math.max(0, Number(raw.refreshTotal) || 0),
    refreshOwner:
      raw.refreshOwner === "cron" || raw.refreshOwner === "ui" ? raw.refreshOwner : null,
    businessDate: String(raw.businessDate ?? date ?? ""),
    dates: Array.isArray(raw.dates) ? raw.dates.map((item) => String(item).slice(0, 10)) : [],
    stations: list.map((item) => {
      const row = (item ?? {}) as Record<string, unknown>;
      return {
        stationCode: String(row.stationCode ?? "").toUpperCase(),
        hasSnapshot: Boolean(row.hasSnapshot),
        fetchedAt: row.fetchedAt == null ? null : String(row.fetchedAt),
        businessDate: String(row.businessDate ?? ""),
        board: normalizeLoadFlashBoard(row.board)
      };
    }).filter((row) => row.stationCode),
    run: normalizeRun(raw.run)
  };
}

export async function fetchLoadFlashTracking(
  date?: string,
  stations?: string[],
  options?: { buckets?: string[] },
): Promise<LoadFlashTrackingRow[]> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }
  const url = new URL(`${baseUrl}/api/admin/executive/edd/load-flash/packages`);
  if (date) url.searchParams.set("date", date);
  if (stations?.length) url.searchParams.set("stations", stations.join(","));
  if (options?.buckets?.length) url.searchParams.set("buckets", options.buckets.join(","));
  let response: Response;
  try {
    response = await fetch(url.toString(), {
      method: "GET",
      headers: { "x-admin-key": adminKey, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(60000)
    });
  } catch (error) {
    throw new EddWorkerError(workerFetchErrorMessage(error, "Unable to load tracking IDs."));
  }
  const raw = await readJson(response);
  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  if (!Array.isArray(raw.rows)) return [];
  return raw.rows.map((item) => {
    const row = (item ?? {}) as Record<string, unknown>;
    return {
      stationCode: String(row.stationCode ?? "").toUpperCase(),
      trackingId: String(row.trackingId ?? "").trim(),
      bucket: String(row.bucket ?? ""),
      state: String(row.state ?? ""),
      edd: String(row.edd ?? ""),
      morning: Boolean(row.morning),
      delivered: Boolean(row.delivered),
      driverId: String(row.driverId ?? "").trim(),
      driverName: String(row.driverName ?? "").trim(),
      isAccessPoint: Boolean(row.isAccessPoint),
      shipOption: String(row.shipOption ?? "").trim(),
      dotDispatched: Boolean(row.dotDispatched),
      dotAtStation: Boolean(row.dotAtStation),
      shipmentValue: row.shipmentValue!=null&&Number.isFinite(Number(row.shipmentValue))?Number(row.shipmentValue):undefined,
      paymentMethod:String(row.paymentMethod||''),firstSeenAt:String(row.firstSeenAt||''),inductedAt:String(row.inductedAt||''),
      rtsValue: row.rtsValue != null && Number.isFinite(Number(row.rtsValue)) ? Number(row.rtsValue) : null,
      lastUpdatedAt: String(row.lastUpdatedAt || ""), rtsReason: String(row.rtsReason || ""),
      rtsAgeDays: row.rtsAgeDays != null ? Number(row.rtsAgeDays) : undefined,
    };
  }).filter((row) => row.trackingId);
}

export type ScrubType = "inStation" | "onRoad";

export type ScrubInvocation = { operator: string | null; at: string };

export type ScrubTypeActivity = {
  /** Newest first; Amazon keeps the last 7 days. */
  invocations: ScrubInvocation[];
  lastAt: string | null;
  error: string | null;
};

export type StationScrubActivity = {
  stationCode: string;
  /** When Amazon was last asked for this station; null before the first fetch. */
  fetchedAt: string | null;
  inStation: ScrubTypeActivity;
  onRoad: ScrubTypeActivity;
};

function normalizeScrubType(raw: unknown): ScrubTypeActivity {
  const entry = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const invocations = Array.isArray(entry.invocations)
    ? entry.invocations
        .map((item) => {
          const row = (item ?? {}) as Record<string, unknown>;
          return { operator: row.operator == null ? null : String(row.operator), at: String(row.at ?? "") };
        })
        .filter((row) => !Number.isNaN(Date.parse(row.at)))
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    : [];
  return {
    invocations,
    lastAt: invocations[0]?.at ?? null,
    error: entry.error == null ? (Array.isArray(entry.invocations) ? null : "No scrub data returned.") : String(entry.error)
  };
}

/**
 * In-Station and On-Road scrub invocations (last 7 days) for the given stations.
 * Reads the worker's saved report (morning sweep or last manual fetch); `refresh`
 * asks Amazon now and saves the result for everyone.
 */
export async function fetchScrubNetwork(stations: string[], options: { refresh?: boolean } = {}): Promise<{ fetchedAt: string; stations: StationScrubActivity[] }> {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) {
    throw new EddWorkerError("EDD worker is not configured. Set EDD_WORKER_URL and EDD_WORKER_ADMIN_KEY.");
  }
  // An empty list would mean "every station" to the worker.
  if (!stations.length) return { fetchedAt: new Date().toISOString(), stations: [] };
  const url = new URL(`${baseUrl}/api/admin/executive/edd/scrub/network${options.refresh ? "/refresh" : ""}`);
  url.searchParams.set("stations", stations.join(","));
  const response = await fetch(url.toString(), {
    method: options.refresh ? "POST" : "GET",
    headers: { "x-admin-key": adminKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(options.refresh ? 55000 : 15000)
  });
  const raw = await readJson(response);
  if (!response.ok) {
    throw new EddWorkerError(String(raw.error ?? `EDD worker returned HTTP ${response.status}.`), {
      code: raw.code == null ? null : String(raw.code)
    });
  }
  const rows = Array.isArray(raw.stations)
    ? raw.stations.map((row) => {
        const entry = (row ?? {}) as Record<string, unknown>;
        return {
          stationCode: String(entry.stationCode ?? "").toUpperCase(),
          fetchedAt: typeof entry.fetchedAt === "string" && !Number.isNaN(Date.parse(entry.fetchedAt)) ? entry.fetchedAt : null,
          inStation: normalizeScrubType(entry.inStation),
          onRoad: normalizeScrubType(entry.onRoad)
        };
      }).filter((row) => row.stationCode)
    : [];
  return { fetchedAt: String(raw.fetchedAt ?? new Date().toISOString()), stations: rows };
}

/** Selected refreshes persist in the worker queue and survive browser closure. */
export async function queueLoadFlashStations(stations: string[], maxAgeMinutes?: 1 | 5) {
  const { baseUrl, adminKey } = workerConfig();
  if (!baseUrl || !adminKey) throw new EddWorkerError('EDD worker is not configured.');
  const response = await fetch(`${baseUrl}/api/admin/executive/edd/load-flash/network/refresh-selected`, {
    method: 'POST', headers: { 'x-admin-key': adminKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ stations, ...(maxAgeMinutes ? {maxAgeMinutes} : {}) }), cache: 'no-store', signal: AbortSignal.timeout(30_000),
  });
  const body = await readJson(response);
  if (!response.ok) throw new EddWorkerError(String(body.error ?? 'Unable to queue station refresh.'));
  return body;
}
