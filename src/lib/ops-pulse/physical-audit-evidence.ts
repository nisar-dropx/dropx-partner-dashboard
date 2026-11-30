export { auditShipments } from "./physical-audit-policy";
import "server-only";
import { lookupTrackingId } from "./tracking-lookup";
import { shipmentAge, type StockItem } from "./physical-audit-policy";
import {
  getPhysicalAudit,
  type physicalAuditAccess,
} from "./physical-audit-server";
export type AuditData = Awaited<ReturnType<typeof getPhysicalAudit>>;
export async function readAuditEvidence(
  view: AuditData,
  access: Awaited<ReturnType<typeof physicalAuditAccess>>,
  ids?: string[],
) {
  if (ids && !ids.length) return [];
  const rows: any[] = [];
  for (let start = 0; ; start += 1000) {
    let query = access.db
      .from("ops_physical_audit_evidence")
      .select("tracking_id,data,fetched_at")
      .eq("audit_id", view.audit.id)
      .eq("company_id", access.auth.companyId!);
    if (ids) query = query.in("tracking_id", ids);
    const q = await query.order("tracking_id").range(start, start + 999);
    if (q.error) throw Error("Saved shipment evidence unavailable.");
    rows.push(...(q.data || []));
    if ((q.data || []).length < 1000) break;
  }
  return rows;
}
export async function captureAuditEvidence(
  view: AuditData,
  access: Awaited<ReturnType<typeof physicalAuditAccess>>,
  tid: string,
) {
  const result = await lookupTrackingId({
    companyId: access.auth.companyId!,
    trackingId: tid,
    locationScopeIds: [view.audit.location_id],
    hasAllLocationAccess: false,
    stationHint: view.audit.station_code,
  });
  const cutoff = view.audit.source_at;
  const data =
    result.status === "found"
      ? {
          ...result,
          ...shipmentAge(result.history, view.audit.station_code, cutoff),
          observedAt: new Date().toISOString(),
        }
      : {
          status: "unavailable",
          ...shipmentAge([], view.audit.station_code, cutoff),
          message:
            "Amazon detail / history unavailable. Census and scan evidence remain recorded.",
        };
  const saved = await access.db.from("ops_physical_audit_evidence").upsert(
    {
      audit_id: view.audit.id,
      company_id: access.auth.companyId,
      tracking_id: tid,
      data,
      fetched_at: new Date().toISOString(),
    },
    { onConflict: "audit_id,tracking_id" },
  );
  if (saved.error) throw Error("Shipment evidence could not be saved.");
  return data;
}
