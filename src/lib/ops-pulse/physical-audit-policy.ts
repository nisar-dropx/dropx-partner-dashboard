export type StockItem = {
  tid: string;
  state: string;
  kind: "expected" | "route" | "review";
  value: number | null;
  updatedAt: string | null;
  driverId: string | null;
};
export type StockCapture = {
  station: string;
  startedAt: string;
  capturedAt: string;
  complete: boolean;
  rows: StockItem[];
  statuses: string[];
};
export type ScanEvent = {
  id: string;
  tracking_id: string;
  created_at: string;
  actor_name: string;
  duplicate: boolean;
};
export function stockSummary(
  items: StockItem[],
  scans: Pick<ScanEvent, "tracking_id">[],
) {
  const expected = new Map(items.map((i) => [i.tid, i])),
    found = new Set(scans.map((s) => s.tracking_id));
  const missing = items.filter((i) => !found.has(i.tid));
  return {
    expected: items.length,
    scanned: found.size,
    matched: items.length - missing.length,
    missing,
    extra: [...found].filter((id) => !expected.has(id)),
    missingValue: missing.reduce((n, i) => n + (i.value ?? 0), 0),
    unknownValues: missing.filter((i) => i.value === null).length,
  };
}
export function validateStockCapture(
  capture: StockCapture,
  station: string,
  now = Date.now(),
) {
  if (
    capture.station !== station ||
    capture.complete !== true ||
    !Array.isArray(capture.rows) ||
    !capture.statuses?.length
  )
    throw Error("The station shipments capture is incomplete.");
  const end = Date.parse(capture.capturedAt),
    start = Date.parse(capture.startedAt);
  if (
    !Number.isFinite(end) ||
    !Number.isFinite(start) ||
    end < start ||
    end > now + 10000 ||
    now - end > 180000
  )
    throw Error("Shipment capture is stale. Refresh before starting.");
  if (
    capture.rows.length > 20000 ||
    new Set(capture.rows.map((r) => r.tid)).size !== capture.rows.length
  )
    throw Error("Invalid or duplicate shipment source.");
  for (const row of capture.rows)
    if (
      !/^[A-Z0-9][A-Z0-9_-]{3,79}$/.test(row.tid) ||
      !["expected", "route", "review"].includes(row.kind)
    )
      throw Error("Invalid shipment in shipment source.");
}
/** Keyboard-wedge scanner timing is a usability guard, not hardware attestation. */
export function validScannerBurst(tid: string, gaps: number[]) {
  return (
    /^(?=.*\d)[A-Z0-9][A-Z0-9_-]{3,79}$/.test(tid) &&
    gaps.length === tid.length - 1 &&
    gaps.every((n) => Number.isFinite(n) && n >= 0 && n <= 150) &&
    gaps.reduce((a, b) => a + b, 0) / Math.max(1, gaps.length) <= 45
  );
}
export function stockChanges(before: StockItem[], after: StockItem[]) {
  const old = new Map(before.map((r) => [r.tid, r])),
    fresh = new Map(after.map((r) => [r.tid, r]));
  return {
    arrived: after.filter((r) => r.kind === "expected" && !old.has(r.tid)),
    moved: before.filter(
      (r) => !fresh.has(r.tid) || fresh.get(r.tid)?.kind !== "expected",
    ),
    openRoutes: after.filter((r) => r.kind === "route"),
    review: after.filter((r) => r.kind === "review"),
  };
}
