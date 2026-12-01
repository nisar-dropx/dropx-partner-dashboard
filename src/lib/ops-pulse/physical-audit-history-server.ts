import "server-only";
import { physicalAuditAccess } from "./physical-audit-server";
import { auditOversight } from "./physical-audit-policy";
import { loadPeopleOperationalHierarchy } from "@/lib/people-operational-hierarchy";
import { nlPeopleClusters } from "./nl-loss-clusters";
import {
  auditReportRange,
  auditReportDay,
  type AuditReportRow,
  type AuditReportFilters,
  emptyAuditReportFilters,
} from "./physical-audit-history";

export async function loadPhysicalAuditReports(from: string, to: string) {
  const range = auditReportRange(from, to),
    access = await physicalAuditAccess();
  const ids = access.stations.map((s) => s.locationId);
  if (!ids.length)
    return {
      rows: [] as AuditReportRow[],
      clusters: [] as { value: string; label: string }[],
    };
  const hierarchy = await loadPeopleOperationalHierarchy(
    access.auth.companyId!,
    ids,
    { includeStationResponsibilities: true },
  );
  if (hierarchy.error)
    throw Error(
      "Current People cluster mapping could not be loaded. Please retry.",
    );
  const clusters = nlPeopleClusters(
    ids.map((id) => ({ id })),
    hierarchy.byLocation,
  );
  const rows: AuditReportRow[] = [];
  for (let offset = 0; ; offset += 1000) {
    const q = await access.db
      .from("ops_physical_audits")
      .select(
        "id,location_id,station_code,created_by,created_by_name,created_at,completed_at,status,result:completion->>result,expected:completion->summary->>expected,available:completion->summary->>scanned,matched:completion->summary->>matched,labels:completion->>labels",
      )
      .eq("company_id", access.auth.companyId!)
      .in("location_id", ids)
      .or(
        `and(completed_at.gte.${range.start},completed_at.lt.${range.end}),and(completed_at.is.null,created_at.gte.${range.start},created_at.lt.${range.end})`,
      )
      .order("created_at", { ascending: false })
      .order("id")
      .range(offset, offset + 999);
    if (q.error) throw Error(q.error.message);
    for (const a of q.data || []) {
      const number = (v: unknown) =>
        a.status === "completed" && v != null && Number.isFinite(Number(v))
          ? Number(v)
          : null;
      const expected = number(a.expected),
        available = number(a.available),
        matched = number(a.matched);
      const owners = clusters.byStation.get(a.location_id);
      rows.push({
        id: a.id,
        locationId: a.location_id,
        station: a.station_code,
        auditor: a.created_by_name || "Not recorded",
        auditorId: a.created_by || "unknown",
        cluster: owners?.cluster || "Not mapped in People",
        clusters: owners?.clusterKeys || ["unmapped"],
        createdAt: a.created_at,
        completedAt: a.completed_at,
        day: auditReportDay(a.completed_at || a.created_at),
        status: a.status,
        result: a.status === "completed" ? a.result || "unverified" : a.status,
        expected,
        available,
        matched,
        missing:
          expected !== null && matched !== null ? expected - matched : null,
        extra:
          available !== null && matched !== null ? available - matched : null,
        labels: number(a.labels),
        canExport: auditOversight(access.auth) || a.status === "completed",
      });
    }
    if (rows.length > 10000)
      throw Error(
        "More than 10,000 audits match. Narrow the date range to get complete totals.",
      );
    if ((q.data || []).length < 1000) break;
  }
  const open=rows.filter(r=>r.status==="scanning");
  for(let start=0;start<open.length;start+=200){
    const chunk=open.slice(start,start+200);
    const {data:progress,error}=await access.db.rpc("physical_audit_live_progress",{p_company:access.auth.companyId,p_ids:chunk.map(r=>r.id)});
    if(error)throw Error("Live audit progress could not be loaded. Please retry.");
    const byId=new Map((progress||[]).map((p:any)=>[p.audit_id,p]));
    for(const row of chunk){
      const p:any=byId.get(row.id);if(!p)continue;
      Object.assign(row,{expected:Number(p.expected),available:Number(p.available),matched:Number(p.matched),missing:Number(p.expected)-Number(p.matched),extra:Number(p.available)-Number(p.matched),labels:Number(p.labels),lastScanAt:p.last_scan_at});
    }
  }
  return { rows, clusters: clusters.options, refreshedAt:new Date().toISOString() };
}
export function parseAuditReportFilters(input: unknown): AuditReportFilters {
  const f = emptyAuditReportFilters();
  if (!input || typeof input !== "object") return f;
  const v = input as Record<string, unknown>;
  if (
    v.search != null &&
    (typeof v.search !== "string" || v.search.length > 200)
  )
    throw Error("Search must be under 200 characters.");
  f.search = String(v.search || "");
  for (const key of [
    "stations",
    "clusters",
    "statuses",
    "auditors",
    "results",
  ] as const) {
    if (v[key] == null) continue;
    if (
      !Array.isArray(v[key]) ||
      v[key].length > 1000 ||
      v[key].some((s: unknown) => typeof s !== "string" || s.length > 150)
    )
      throw Error("Invalid report filter.");
    f[key] = v[key] as string[];
  }
  return f;
}
