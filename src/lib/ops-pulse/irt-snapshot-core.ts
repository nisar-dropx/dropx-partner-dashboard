/**
 * IRT dashboard snapshots - pure helpers (no I/O) so they can be unit-tested.
 * The VM worker (workers/irt-alerter) POSTs partial snapshots; the latest merged snapshot is stored per store.
 */

export type IrtShipmentCounts = {
  total: number;
  clean: number;
  needReason: number;
  reconciledShortage: number;
  needAck: number;
  reconPending: number;
  stale: number;
};

export type IrtSummaryDay = {
  date: string;
  received: number;
  stow: number;
  dmg: number;
  short: number;
  tsr?: number;
  overage?: number;
  iog?: number;
  shipments?: number;
  reconciled?: number;
  reconciledShortage?: number;
  inProgress?: number;
  overdue?: number;
  ackPending?: number;
};

/** Compact shipment line stored for the store detail view. */
export type IrtShipmentRow = {
  refId?: string;
  fc?: string;
  receivedOn?: string | null;
  receivedDate?: string | null;
  received?: number;
  stow?: number;
  pending?: number;
  dmg?: number;
  short?: number;
  status?: string | null;
  needsReason?: boolean;
  reconPct?: number | null;
};

export type IrtSnapshotData = {
  store?: string;
  city?: string | null;
  istDate?: string;
  yesterday?: string;
  parts?: string[];
  errors?: Record<string, string>;
  partsUpdatedAt?: Record<string, string>;
  alerts?: {
    dMinus1?: unknown;
    pendingAcks?: { dmg: number; short: number; iog: number; total: number };
    items?: { type?: string; severity?: string; title?: string; desc?: string }[];
  } | null;
  summary?: IrtSummaryDay[];
  shipmentCounts?: Record<string, IrtShipmentCounts>;
  stowByDate?: Record<string, { shipments: number; received: number; stow: number; pending: number }>;
  shipmentRows?: IrtShipmentRow[];
  shipmentsComplete?: boolean;
  reconThreshold?: number;
  iol?: { lastRefresh?: string | null; isLoading?: boolean; cols?: string[]; rows: { name: string; cells: Record<string, number> }[] } | null;
  [key: string]: unknown;
};

export type IrtIncomingStore = { storeCode: string; data: IrtSnapshotData };
export type IrtIncoming = { scrapedAt: string; stores: IrtIncomingStore[] };

const MAX_STORES = 50;
const KEEP_DAYS = 4;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function validateIrtPayload(body: unknown): { ok: true; value: IrtIncoming } | { ok: false; error: string } {
  if (!isObject(body)) return { ok: false, error: "Body must be a JSON object." };
  const scrapedAt = String(body.scrapedAt ?? "");
  if (!Number.isFinite(Date.parse(scrapedAt))) return { ok: false, error: "scrapedAt must be an ISO timestamp." };
  if (!Array.isArray(body.stores) || body.stores.length === 0 || body.stores.length > MAX_STORES) {
    return { ok: false, error: `stores must be a non-empty array (max ${MAX_STORES}).` };
  }
  const stores: IrtIncomingStore[] = [];
  for (const raw of body.stores) {
    if (!isObject(raw)) return { ok: false, error: "Each store must be an object." };
    const storeCode = String(raw.storeCode ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9]{2,12}$/.test(storeCode)) return { ok: false, error: `Invalid storeCode "${storeCode}".` };
    if (!isObject(raw.data)) return { ok: false, error: `Store ${storeCode} is missing data.` };
    stores.push({ storeCode, data: raw.data as IrtSnapshotData });
  }
  return { ok: true, value: { scrapedAt: new Date(scrapedAt).toISOString(), stores } };
}

const MAX_STORED_SHIPMENT_ROWS = 400;

/**
 * Shipment lines: replace the dates this run loaded, keep the other dates still inside the retention window.
 * A today-only poll must not drop yesterday, and lines for dates that aged out must not accumulate.
 * Incoming lines come first so the cap can never drop what was just loaded.
 */
function mergeShipmentRows(prev: IrtSnapshotData["shipmentRows"], incoming: IrtSnapshotData): IrtSnapshotData["shipmentRows"] {
  if (!Array.isArray(incoming.shipmentRows)) return prev;
  const replaced = new Set<string>();
  for (const row of incoming.shipmentRows) if (row.receivedDate) replaced.add(String(row.receivedDate));
  for (const date of Object.keys(incoming.stowByDate ?? {})) replaced.add(date);
  for (const date of Object.keys(incoming.shipmentCounts ?? {})) replaced.add(date);
  const floor = incoming.istDate ? retentionFloor(incoming.istDate) : null;
  const kept = (prev ?? []).filter(
    (row) => row.receivedDate && !replaced.has(String(row.receivedDate)) && (floor == null || String(row.receivedDate) >= floor),
  );
  return [...incoming.shipmentRows, ...kept].slice(0, MAX_STORED_SHIPMENT_ROWS);
}

function retentionFloor(today: string): string {
  return new Date(Date.parse(`${today}T00:00:00Z`) - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
}

function pruneDates<T>(obj: Record<string, T> | undefined, today: string | undefined): Record<string, T> {
  if (!obj) return {};
  if (!today) return { ...obj };
  const floor = retentionFloor(today);
  return Object.fromEntries(Object.entries(obj).filter(([d]) => d >= floor));
}

/**
 * The worker only fetches some parts per run (an hourly stow poll can skip yesterday's shipments), so an
 * incoming snapshot is merged over the stored one: new parts replace old ones, parts that were not fetched (or failed)
 * keep their previous value, and per-date maps are merged by date.
 */
export function mergeIrtSnapshot(old: IrtSnapshotData | null, incoming: IrtSnapshotData, scrapedAt: string): IrtSnapshotData {
  const prev = old ?? {};
  const fetched = Array.isArray(incoming.parts) ? incoming.parts.map(String) : [];

  const merged: IrtSnapshotData = { ...prev, ...incoming };
  merged.shipmentCounts = pruneDates({ ...prev.shipmentCounts, ...incoming.shipmentCounts }, incoming.istDate);
  merged.stowByDate = pruneDates({ ...prev.stowByDate, ...incoming.stowByDate }, incoming.istDate);
  merged.shipmentRows = mergeShipmentRows(prev.shipmentRows, incoming);
  merged.partsUpdatedAt = { ...prev.partsUpdatedAt };
  for (const part of fetched) merged.partsUpdatedAt[part] = scrapedAt;

  const keptErrors = Object.fromEntries(Object.entries(prev.errors ?? {}).filter(([part]) => !fetched.includes(part)));
  merged.errors = { ...keptErrors, ...(incoming.errors ?? {}) };
  return merged;
}

export type IrtTone = "good" | "warn" | "bad" | "muted";

export type IrtStoreSummary = {
  pendingAcks: number | null;
  stowDate: string | null;
  stowReceived: number;
  stowStowed: number;
  stowPct: number | null;
  stowTone: IrtTone;
  iolOver7: number | null;
  iolOver14: number | null;
  reconDate: string | null;
  reconIssues: number | null;
  reconPending: number | null;
};

export function stowTone(pct: number | null): IrtTone {
  if (pct == null) return "muted";
  return pct > 98 ? "good" : pct > 95 ? "warn" : "bad";
}

export function summarizeIrtStore(data: IrtSnapshotData | null): IrtStoreSummary {
  const empty: IrtStoreSummary = {
    pendingAcks: null, stowDate: null, stowReceived: 0, stowStowed: 0, stowPct: null, stowTone: "muted",
    iolOver7: null, iolOver14: null, reconDate: null, reconIssues: null, reconPending: null
  };
  if (!data) return empty;

  const today = data.istDate ?? null;
  const fromShipments = today ? data.stowByDate?.[today] : undefined;
  const fromSummary = today ? data.summary?.find((d) => d.date === today) : undefined;
  const received = fromShipments?.received ?? fromSummary?.received ?? 0;
  const stowed = fromShipments?.stow ?? fromSummary?.stow ?? 0;
  const pct = received > 0 ? Math.round((stowed / received) * 1000) / 10 : null;

  const grand = data.iol?.rows?.find((r) => r.name === "Grand Total")?.cells;
  const over14 = grand ? Number(grand["> 14 days"] ?? 0) : null;
  const over7 = grand ? Number(grand["7-14 days"] ?? 0) + Number(grand["> 14 days"] ?? 0) : null;

  const reconDate = data.yesterday ?? null;
  const counts = reconDate ? data.shipmentCounts?.[reconDate] : undefined;

  return {
    pendingAcks: data.alerts?.pendingAcks ? Number(data.alerts.pendingAcks.total ?? 0) : null,
    stowDate: today,
    stowReceived: received,
    stowStowed: stowed,
    stowPct: pct,
    stowTone: stowTone(pct),
    iolOver7: over7,
    iolOver14: over14,
    reconDate,
    reconIssues: counts ? counts.needReason + counts.needAck + counts.reconciledShortage + counts.stale : null,
    reconPending: counts ? counts.reconPending : null
  };
}

/** Minutes since the snapshot was scraped, or null. */
export function snapshotAgeMinutes(scrapedAt: string | null, nowMs: number): number | null {
  if (!scrapedAt) return null;
  const ms = Date.parse(scrapedAt);
  return Number.isFinite(ms) ? Math.max(0, Math.round((nowMs - ms) / 60_000)) : null;
}

/** Dashboard data older than this is flagged (the VM polls every 30 minutes). */
export const IRT_STALE_AFTER_MINUTES = 90;
