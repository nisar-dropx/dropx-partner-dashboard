import "server-only";
import { reconcileAuditCustody } from "./physical-audit-custody-evidence";
export { auditViewResponse, auditScanResponse } from "./physical-audit-privacy";
import { getAuthorization, hasPermission } from "@/lib/authorization";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { loadEddStations } from "./edd-stations";
import { loadEddLedger } from "./edd-ledger";
import { auditShipmentHandling } from "./physical-audit-handling";
import {
  validateStockCapture,
  auditOversight,
  maskAuditTid,
  type StockCapture,
  type StockItem,
} from "./physical-audit-policy";

export async function physicalAuditAccess(write = false, withStations = true) {
  const auth = await getAuthorization();
  if (
    !auth?.companyId ||
    !hasPermission(auth, "station_audits", "access") ||
    (write && auth.readOnly)
  )
    throw Error("Audit access denied.");
  if (!supabaseAdmin) throw Error("Database unavailable.");
  const stations = withStations
    ? await loadEddStations(
        auth.companyId,
        auth.locationScopeIds,
        auth.hasAllLocationAccess,
      )
    : [];
  return { auth, stations, db: supabaseAdmin };
}
export async function physicalAuditHeader(
  id: string,
  access: Awaited<ReturnType<typeof physicalAuditAccess>>,
) {
  const q = await access.db
    .from("ops_physical_audits")
    .select("id,location_id,station_code,created_by,status,created_at")
    .eq("id", id)
    .eq("company_id", access.auth.companyId!)
    .maybeSingle();
  if (q.error) throw Error(q.error.message);
  const a = q.data;
  if (
    !a ||
    (!access.auth.hasAllLocationAccess &&
      !access.auth.locationScopeIds.includes(a.location_id))
  )
    throw Error("Audit outside your station access.");
  return a;
}
async function auditAssociateNames(rows:StockItem[],names=new Map<string,string>()) {
  const knownName=(r:StockItem)=>r.driverName?.trim() && r.driverName.trim().toUpperCase()!==r.driverId?.trim().toUpperCase() ? r.driverName : null;
  const missing=[...new Set<string>(rows.filter((r:StockItem)=>r.driverId && !knownName(r) && !names.has(r.driverId.trim().toUpperCase())).map((r:StockItem)=>r.driverId!.trim().toUpperCase()))];
  // One indexed identity read per capture, bounded and optional. Never in the scan path.
  if(missing.length && supabaseAdmin)try {
    const {data:profiles}=await supabaseAdmin.from("driver_profiles").select("transporter_id,name").in("transporter_id",missing).abortSignal(AbortSignal.timeout(1000));
    for(const p of profiles||[])if(p.name)names.set(p.transporter_id,p.name);
  }catch{}
  return rows.map(r=>({...r,driverName:knownName(r) || (r.driverId && names.get(r.driverId.trim().toUpperCase())) || null}));
}
export async function capturePhysicalStock(
  station: string,
): Promise<StockCapture> {
  const base = (process.env.EDD_WORKER_URL || "").replace(/\/$/, ""),
    key = process.env.EDD_WORKER_ADMIN_KEY;
  if (!base || !key) throw Error("Amazon shipment connection is unavailable.");
  // Reuse station-scoped compact history while the census runs. Missing history
  // affects guidance only; it must not block scanning or trigger per-scan fetches.
  const history = loadEddLedger([station], "counting", AbortSignal.timeout(4000))
    .catch(() => null);
  const response = await fetch(`${base}/api/admin/physical-audit/census`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-admin-key": key },
    body: JSON.stringify({ station }),
    signal: AbortSignal.timeout(160000),
    cache: "no-store",
  });
  const data = await response.json();
  if (!response.ok)
    throw Error(data.error || "Amazon shipment could not be verified.");
  validateStockCapture(data, station);
  const packages = new Map((await history)?.get(station)?.packages.map((p) => [p.trackingId, p]) || []);
  const names=new Map<string,string>();
  for(const p of packages.values()) {
    const id=p.driverId?.trim().toUpperCase(), name=p.driverName?.trim();
    if(id && name && name.toUpperCase()!==id && !(p.verification?.driverId && p.verification.driverId!==id && p.verification.driverName===name))names.set(id,name);
  }
  data.rows=await auditAssociateNames(data.rows,names);
  data.rows = data.rows.map((r: StockItem) => {
    const pkg=packages.get(r.tid);
    const row=reconcileAuditCustody({...r,driverName:r.driverName || null},station,pkg?.verification?.auditCustody);
    return {...row,handling:auditShipmentHandling(row,pkg,data.capturedAt)};
  });
  return data;
}
export async function getPhysicalAudit(
  id: string,
  access: Awaited<ReturnType<typeof physicalAuditAccess>>,
) {
  const { db, auth, stations } = access;
  const { data: audit, error } = await db
    .from("ops_physical_audits")
    .select("*")
    .eq("company_id", auth.companyId!)
    .eq("id", id)
    .maybeSingle();
  if (error) throw Error(error.message);
  if (
    !audit ||
    !stations.some(
      (s) =>
        s.locationId === audit.location_id && s.code === audit.station_code,
    )
  )
    throw Error("Audit unavailable in your location scope.");
  // Explicit paging avoids Supabase's row limit silently clipping scans/history.
  const events: any[] = [];
  for (let start = 0; ; start += 1000) {
    const page = await db
      .from("ops_physical_audit_events")
      .select("*")
      .eq("company_id", auth.companyId!)
      .eq("audit_id", id)
      .order("created_at")
      .order("id")
      .range(start, start + 999);
    if (page.error) throw Error(page.error.message);
    events.push(...(page.data || []));
    if ((page.data || []).length < 1000) break;
    if (start >= 100000) throw Error("Audit event limit exceeded.");
  }
  const expected = new Map<string, StockItem>(
    (audit.baseline as StockCapture).rows
      .filter((r) => r.kind === "expected")
      .map((r) => [r.tid, r]),
  );
  for (const event of events.filter((e) => e.kind === "check"))
    for (const item of (event.data.capture?.rows || []) as StockItem[])
      if (item.kind === "expected" && !expected.has(item.tid)) expected.set(item.tid, item);
      else if (expected.has(item.tid) && item.handling)
        expected.set(item.tid, { ...expected.get(item.tid)!, handling: item.handling });
  const latestCapture=events.filter(e=>e.kind==="check").at(-1)?.data.capture || audit.baseline;
  latestCapture.rows=await auditAssociateNames(latestCapture.rows);
  const mail =
    audit.status === "completed"
      ? await db
          .from("ops_physical_audit_mail")
          .select("status,error,sent_at,recipients,started_at")
          .eq("audit_id", id)
          .eq("company_id", auth.companyId!)
          .maybeSingle()
      : null;
  if (mail?.error) throw Error("Audit notification status unavailable.");
  return {
    audit,
    mail: mail?.data || null,
    events,
    items: [...expected.values()],
    canEdit:
      !auth.readOnly &&
      audit.created_by === auth.userId &&
      audit.status === "scanning",
  };
}

export async function recordPhysicalEvent(
  access: Awaited<ReturnType<typeof physicalAuditAccess>>,
  id: string,
  eventId: string,
  kind: string,
  tid: string | null,
  data: unknown,
  version: number | null = null,
) {
  const { data: event, error } = await access.db.rpc(
    "record_physical_audit_event",
    {
      p_company: access.auth.companyId,
      p_audit: id,
      p_actor: access.auth.userId,
      p_name: access.auth.fullName || access.auth.email || "Auditor",
      p_event: eventId,
      p_kind: kind,
      p_tid: tid,
      p_data: data,
      p_version: version,
    },
  );
  if (error) throw Error(error.message.replace(/\bstock\b/gi, "shipments"));
  return event;
}
