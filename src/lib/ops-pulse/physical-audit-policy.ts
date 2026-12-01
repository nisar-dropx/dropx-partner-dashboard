import { auditEvidenceMatches, type AuditCustodyEvidence } from "./physical-audit-custody-evidence.ts";
export type StockItem = {
  custody?: AuditCustodyEvidence;
  tid: string;
  state: string;
  kind: "expected" | "route" | "review";
  value: number | null;
  updatedAt: string | null;
  driverId: string | null;
  displayTid?: string;
  shipmentType?: string | null;
  sourceDirection?: string | null;
  paymentMethod?: string | null;
  driverName?: string | null;
  lastScanBy?: string | null;
  handling?: {
    code: "dispatch" | "hfr" | "hcr" | "fc" | "road" | "rejected" | "review" | "return_area";
    label: string;
    detail: string;
    colour: "blue" | "amber" | "red" | "slate";
    attempts: number | null;
    checkedAt: string;
    sourceStatus?: string;
    sourceUpdatedAt?: string | null;
  };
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
export type ShipmentAuditSource = {
  id: string;
  station: string;
  auditor: string;
  capturedAt: string;
  completedAt: string;
  expected: number;
  available: number;
  matched: number;
  missing: number;
  extra: number;
  custody: number;
  sourceConflicts?: number;
  movements: number;
  labels: number;
};

/** A completed, same-location count is evidence; editable form totals are not. */
export function shipmentAuditReconciliation(
  view: { audit: any; items: StockItem[]; events: any[] },
  target: {
    companyId: string;
    locationId: string;
    savedSourceId?: string;
    startedAt?: string | null;
  },
  now = Date.now(),
) {
  const a = view.audit;
  if (a.company_id !== target.companyId || a.location_id !== target.locationId)
    throw Error("Choose a shipment audit for this station.");
  if (a.status !== "completed" || !a.completed_at)
    throw Error("Complete the shipment scan audit before linking it.");
  const completed = Date.parse(a.completed_at);
  if (
    !Number.isFinite(completed) ||
    completed > now ||
    (target.savedSourceId !== a.id && now - completed > 12 * 3600000)
  )
    throw Error("Use a shipment audit completed within the last 12 hours.");
  if (
    target.savedSourceId !== a.id &&
    target.startedAt &&
    Date.parse(a.source_at) < Date.parse(target.startedAt) - 30 * 60000
  )
    throw Error(
      "This count predates the station visit. Start a fresh shipment scan.",
    );
  const checks = view.events.filter((e) => e.kind === "check");
  const check = checks.at(-1);
  if (!check?.data?.capture?.complete)
    throw Error("The shipment audit is missing its verified closing check.");
  const expected = [...new Set(view.items.map((i) => i.tid))];
  const scanned = [
    ...new Set<string>(
      view.events.filter((e) => e.kind === "scan").map((e) => e.tracking_id),
    ),
  ];
  const summary = stockSummary(
    view.items,
    scanned.map((tracking_id) => ({ tracking_id })),
  );
  const source: ShipmentAuditSource = {
    id: a.id,
    station: a.station_code,
    auditor: a.created_by_name,
    capturedAt: a.source_at,
    completedAt: a.completed_at,
    expected: summary.expected,
    available: summary.scanned,
    matched: summary.matched,
    missing: summary.missing.length,
    extra: summary.extra.length,
    custody: check.data.capture.rows.filter(
      (r: StockItem) => r.kind !== "expected",
    ).length,
    sourceConflicts: check.data.capture.rows.filter(
      (r: StockItem) => r.kind === "review",
    ).length,
    movements: check.data.changes?.moved?.length || 0,
    labels: view.events.filter((e) => e.kind === "label").length,
  };
  return { expected, scanned, source };
}

/** A delayed Enter must not submit a barcode left in the capture buffer. */
export function validScannerTerminator(
  lastCharacterAt: number | undefined,
  now: number,
) {
  return (
    lastCharacterAt !== undefined &&
    now >= lastCharacterAt &&
    now - lastCharacterAt <= 150
  );
}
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
  live = false,
) {
  if (!row) return false;
  return (
    (!live && row.data?.status === "found") ||
    (Number.isFinite(Date.parse(row.fetched_at || "")) &&
      now >= Date.parse(row.fetched_at!) &&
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
/** Classify against the capture's IST date, never the date a historical audit is opened. */
export function auditCustodyStatus(item: StockItem, capturedAt: string) {
  const stamp = Date.parse(item.updatedAt || ""),
    cutoff = Date.parse(capturedAt);
  const day = (v: number) => Math.floor((v + 19800000) / 86400000);
  const age =
    Number.isFinite(stamp) && Number.isFinite(cutoff) && stamp <= cutoff
      ? day(cutoff) - day(stamp)
      : null;
  const state = item.state
    .trim()
    .replace(/\s*\([^)]*\)\s*$/, "")
    .toUpperCase()
    .replace(/[ -]+/g, "_");
  const period =
    age === null ? "Date unavailable" : age === 0 ? "Today" : "Previous days";
  if (item.kind === "review")
    return {
      category: "review" as const,
      label: "Source needs review",
      age,
      period,
    };
  const proof=auditEvidenceMatches(item,item.custody)?item.custody:undefined;
  if(proof && proof.state!=="unknown") {
    if(proof.state==="rts")return {category:"rts" as const,label:"RTS receipt pending · verified",age,period};
    if(proof.state==="road" && age===0)return {category:"road" as const,label:"Out on road · verified",age,period};
    const label=proof.state==="station" ? "Station receipt / hold confirmed" : proof.state==="away" ? "Moved beyond station" : proof.state==="delivered" ? "Delivery confirmed" : "Prior-day route · return unconfirmed";
    return {category:"review" as const,label,age,period};
  }
  // Explicit return collection proves associate custody. A generic failure or
  // transit label does not: Amazon also uses those for administrative updates.
  if(/^(IN_TRANSIT_CUSTOMER_TO_DS|PICKUP_DONE|MFN_PICKUP_DONE)$/.test(state))
    return {category:"rts" as const,label:"Return collection · receipt pending",age,period};
  if((/^(OUT_FOR_DELIVERY|IN_TRANSIT_TO_CUSTOMER|ON_ROAD_WITH_DELIVERY_ASSOCIATE)$/.test(state) || (/^(IN_TRANSIT|DEPARTED)$/.test(state) && item.sourceDirection === "DS -> Customer")) && age===0)
    return {category:"road" as const,label:"Out on road",age,period};
  return {
    category: "review" as const,
    label: "Route / return needs verification",
    age,
    period,
  };
}
export function stationCustodyVisible(row: StockItem, capturedAt: string) {
  return row.kind === "route";
}

export function auditCustodyGroups(rows: StockItem[], capturedAt: string) {
  const groups = new Map<
    string,
    {
      key: string;
      name: string;
      driverId: string | null;
      category: "road" | "rts" | "review";
      rows: (StockItem & ReturnType<typeof auditCustodyStatus>)[];
    }
  >();
  for (const row of new Map(rows.map((r) => [r.tid, r])).values()) {
    if (row.kind === "expected") continue;
    const status = auditCustodyStatus(row, capturedAt);
    const driverId = row.driverId?.trim().toUpperCase() || null;
    const name = row.driverName?.trim() || driverId || "Associate not supplied";
    const key = `${status.category}:${driverId || (row.driverName?.trim().toLowerCase() ? `name:${row.driverName.trim().toLowerCase()}` : "unassigned")}`;
    const group = groups.get(key) || {
      key,
      name,
      driverId,
      category: status.category,
      rows: [],
    };
    if (row.driverName?.trim()) group.name = row.driverName.trim();
    group.rows.push({ ...row, ...status });
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((g) => ({
      ...g,
      rows: g.rows.sort(
        (a, b) => (b.age ?? -1) - (a.age ?? -1) || a.tid.localeCompare(b.tid),
      ),
    }))
    .sort(
      (a, b) =>
        (b.rows[0]?.age ?? -1) - (a.rows[0]?.age ?? -1) ||
        b.rows.length - a.rows.length ||
        a.name.localeCompare(b.name),
    );
}
/** Reconcile physical evidence without claiming an Amazon RTS transaction occurred. */
export function auditCustodyReconciliation(view: {audit: any; events: any[]}) {
  const captures: StockCapture[] = [view.audit.baseline, ...view.events
    .filter(e => e.kind === "check" && e.data?.capture?.complete)
    .map(e => e.data.capture)].filter(Boolean);
  const latest = captures.at(-1);
  const current = new Map<string, StockItem>((latest?.rows || []).map(r => [r.tid,r]));
  const seen = new Map<string, {item: StockItem; wasRts: boolean}>();
  for (const capture of captures) for (const row of capture.rows) {
    if (row.kind !== "route") continue;
    const previous = seen.get(row.tid);
    seen.set(row.tid,{item:row,wasRts:Boolean(previous?.wasRts || auditCustodyStatus(row,capture.capturedAt).category === "rts")});
  }
  const scans = new Map<string, any>();
  for (const event of view.events) if(event.kind === "scan" && !event.duplicate) {
    const old=scans.get(event.tracking_id);
    if(!old || Date.parse(event.created_at)>Date.parse(old.created_at))scans.set(event.tracking_id,event);
  }
  const rows = [...seen].map(([tid, past]) => {
    const row=current.get(tid), item=row || past.item, scan=scans.get(tid);
    const status=row && row.kind === "route" ? auditCustodyStatus(row,latest!.capturedAt) : null;
    const sourceRts=status?.category === "rts";
    const movementAt=row && auditEvidenceMatches(row,row.custody) ? row.custody?.at : row?.updatedAt;
    const deviceTime=Date.parse(scan?.data?.scannedAt || "");
    const cutoff=Date.parse(view.audit.source_at || captures[0]?.capturedAt || "");
    const exactTime=Number.isFinite(deviceTime) && deviceTime>=cutoff && deviceTime<=Date.parse(scan?.created_at || "")+5000;
    // Old/offline scans have a saved time only. They can prove presence after
    // pre-audit movements, never after a movement that happened during the audit.
    const physicalTime=exactTime ? deviceTime : cutoff;
    const afterMovement=Boolean(scan && movementAt && physicalTime>=Date.parse(movementAt));
    const physicallyConfirmed=Boolean(sourceRts && afterMovement);
    const outcome = sourceRts
      ? physicallyConfirmed ? "Scanned at station · Amazon RTS still pending" : scan ? exactTime ? "Route updated after scan · verify custody" : "Scan timing unverified · confirm custody" : "RTS pending · not scanned"
      : row?.kind === "expected" ? scan ? "Scanned · source confirms station receipt" : "Source confirms station receipt · not scanned"
      : !row ? scan ? "Scanned · absent from closing source; verify" : "Absent from closing source · verify"
      : scan ? afterMovement ? "Scanned at station · source route mismatch" : "Route updated after scan · verify custody" : status?.label || "Custody needs verification";
    return {tid,item,wasRts:past.wasRts,sourceRts,physicallyConfirmed,outcome,scanAt:exactTime ? scan.data.scannedAt : scan?.created_at || null,scanTimeBasis:exactTime ? "Device capture" : "Server saved time",scanBy:scan?.actor_name || null,sourceStatus:row?.state || "Not in closing source",movementAt:movementAt || null};
  });
  return {rows,sourceRts:rows.filter(r=>r.sourceRts).length,scannedRts:rows.filter(r=>r.physicallyConfirmed).length,
    remainingRts:rows.filter(r=>r.sourceRts && !r.physicallyConfirmed).length,
    movedAfterScan:rows.filter(r=>r.sourceRts && r.scanAt && !r.physicallyConfirmed).length};
}
export function auditFinding(
  summary: ReturnType<typeof stockSummary>,
  labels: number,
  changes: ReturnType<typeof stockChanges>,
) {
  return summary.missing.length ||
    summary.extra.length ||
    labels ||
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
      !["expected", "route", "review"].includes(row.kind) ||
      typeof row.state !== "string" || !row.state.trim() ||
      (row.value !== null && (typeof row.value !== "number" || !Number.isFinite(row.value) || row.value < 0)) ||
      (row.updatedAt !== null && (!Number.isFinite(Date.parse(row.updatedAt)) || Date.parse(row.updatedAt) > end + 10000))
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
