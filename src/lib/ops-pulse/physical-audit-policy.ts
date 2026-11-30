export type StockItem = {
  tid: string;
  state: string;
  kind: "expected" | "route" | "review";
  value: number | null;
  updatedAt: string | null;
  driverId: string | null;
  displayTid?: string;
  shipmentType?: string | null;
  driverName?: string | null;
  lastScanBy?: string | null;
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

/** Location scope size is never an oversight permission. Unknown roles stay blind. */
export function auditOversight(auth: {
  isMasterOwner?: boolean;
  roleCode?: string | null;
  effectiveRoleCodes?: string[];
}) {
  const roles = [...(auth.effectiveRoleCodes || []), auth.roleCode || ""];
  return Boolean(
    auth.isMasterOwner ||
    roles.some(
      (role) =>
        /^(OWNER|ADMIN|CLUSTER_HEAD|NATIONAL_HEAD|REGIONAL_HEAD|ZONAL_HEAD|PROGRAM_HEAD|CONTROL_TOWER|TECH)$/.test(
          role,
        ) ||
        /^(OPERATIONS|WORKFORCE)_(CLM|CLUSTER_HEAD|AOM|CM|BH|HLM|NH|NATIONAL_HEAD|REGIONAL_HEAD|RM|ZONAL_HEAD|PROGRAM_HEAD|PGM|MANAGING_PARTNER|OWNER|FINMGR|SLPM|CT|CONTROL_TOWER|CONTROL_TOWER_ASSOCIATE|TECH|FSD)$/.test(
          role,
        ),
    ),
  );
}
export const maskAuditTid = (tid: string) =>
  "X".repeat(Math.max(0, tid.length - 3)) + tid.slice(-3);
export function auditEvidenceReusable(
  row: { data?: { status?: string }; fetched_at?: string } | undefined,
  now = Date.now(),
) {
  if (!row) return false;
  return (
    row.data?.status === "found" ||
    (Number.isFinite(Date.parse(row.fetched_at || "")) &&
      now - Date.parse(row.fetched_at!) < 300000)
  );
}
export function custodyLabel(item: StockItem) {
  if (item.kind === "review") return "Source needs review";
  if (item.kind === "expected") return "Expected at station";
  if (/FAIL|ATTEMPT|REJECT|UNDELIVERABLE/i.test(item.state))
    return "RTS receipt pending";
  if (/CUSTOMER_TO_DS|PICKUP_DONE/i.test(item.state))
    return "Return with associate";
  return "On road / custody pending";
}
export function auditFinding(
  summary: ReturnType<typeof stockSummary>,
  labels: number,
  changes: ReturnType<typeof stockChanges>,
) {
  return summary.missing.length ||
    summary.extra.length ||
    labels ||
    changes.openRoutes.length ||
    changes.review.length ||
    changes.moved.length
    ? "discrepancies"
    : "matched";
}
/** Only explicit station receipt/induction evidence establishes dwell. An arbitrary update does not. */
export function shipmentAge(
  history: {
    time: string | null;
    state: string;
    source?: string | null;
    destination?: string | null;
  }[],
  station: string,
  cutoff: string,
) {
  const end = Date.parse(cutoff);
  const sorted = history
    .filter((h) => h.time && Date.parse(h.time) <= end)
    .sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  const local = (h: (typeof sorted)[number]) =>
    [h.source, h.destination].some((v) => v?.trim().toUpperCase() === station);
  const induction = sorted.find(
    (h) => /^INDUCT(ED)?$/i.test(h.state) && local(h),
  );
  const custody = sorted.find(
    (h) =>
      /^(RECEIVED|ARRIVED|AT_STATION|INDUCT|INDUCTED|DEPARTED|OUT_FOR_DELIVERY|IN_TRANSIT_TO_CUSTOMER)$/i.test(
        h.state,
      ) && local(h),
  );
  const receipt =
    custody &&
    /^(RECEIVED|ARRIVED|AT_STATION|INDUCT|INDUCTED)$/i.test(custody.state)
      ? custody.time
      : null;
  const istDay = (time: number) => Math.floor((time + 19800000) / 86400000);
  const days = receipt
    ? Math.max(0, istDay(end) - istDay(Date.parse(receipt)))
    : null;
  return {
    inductedAt: induction?.time || null,
    stationReceivedAt: receipt,
    ageDays: days,
    ageBucket:
      days === null
        ? "Unverified"
        : days === 0
          ? "Today"
          : days <= 2
            ? "1–2 days"
            : days <= 7
              ? "3–7 days"
              : days <= 14
                ? "8–14 days"
                : "15+ days",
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

export function auditShipments(view: {
  audit: any;
  items: StockItem[];
  events: any[];
}): StockItem[] {
  const latest =
    view.events.filter((e) => e.kind === "check").at(-1)?.data.capture ||
    view.audit.baseline;
  const map = new Map<string, StockItem>(view.items.map((r) => [r.tid, r]));
  for (const r of latest.rows) if (!map.has(r.tid)) map.set(r.tid, r);
  for (const e of view.events)
    if (e.kind === "scan" && !map.has(e.tracking_id))
      map.set(e.tracking_id, {
        tid: e.tracking_id,
        state: "Outside expected list",
        kind: "review",
        value: null,
        updatedAt: null,
        driverId: null,
      });
  return [...map.values()];
}
