import "server-only";
import type { ChallanContext } from "@/lib/challan-context";
import { readAllRows } from "@/lib/supabase-pagination";
import { supabaseAdmin } from "@/lib/supabase-admin";

export type FleetChallanStatus =
  | "pending_review"
  | "disputed"
  | "approved_for_recovery"
  | "recovering"
  | "recovered"
  | "disposed"
  | "cancelled"
  | "paid_external";

export type FleetChallan = {
  context?: ChallanContext;
  recoveryStations: string[];
  id: string;
  vehicleId: string;
  vehicleNo: string;
  stationCode: string;
  stateCode: string;
  challanNumber: string;
  offenseAt: string | null;
  offenseDate: string | null;
  offenseDescription: string;
  issuingAuthority: string;
  amount: number;
  status: FleetChallanStatus;
  source: string;
  evidenceUrl: string;
  driveFileId: string;
  hasOfficialPdf: boolean;
  driveViewUrl: string;
  driveMimeType: string;
  responsibleNote: string;
  recoveryMonth: string | null;
  recoveryCaseKey: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type FleetChallanEvent = {
  id: string;
  action: string;
  fromStatus: string | null;
  toStatus: string | null;
  actorName: string;
  note: string;
  createdAt: string;
};

const text = (value: unknown) => String(value ?? "").trim();

export function mapFleetChallan(row: any): FleetChallan {
  return {
    recoveryStations: row.recovery_station_codes || [row.station_code],
    id: row.id,
    vehicleId: row.vehicle_id,
    vehicleNo: text(row.vehicle_no).toUpperCase(),
    stationCode: text(row.station_code).toUpperCase(),
    stateCode: text(row.state_code).toUpperCase(),
    challanNumber: text(row.challan_number).toUpperCase(),
    offenseAt: row.offense_at ?? null,
    offenseDate: row.offense_date ?? null,
    offenseDescription: text(row.offense_description),
    issuingAuthority: text(row.issuing_authority) || "unknown",
    amount: Number(row.amount) || 0,
    status: row.status,
    source: text(row.source) || "manual",
    evidenceUrl: text(row.evidence_url),
    driveFileId: text(row.drive_file_id),
    hasOfficialPdf: !!row.official_pdf_file_id,
    driveViewUrl: text(row.drive_view_url),
    driveMimeType: text(row.drive_mime_type),
    responsibleNote: text(row.responsible_note),
    recoveryMonth: row.recovery_month ?? null,
    recoveryCaseKey: row.recovery_case_key ?? null,
    reviewedAt: row.reviewed_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export async function listFleetChallans(companyId: string, stationCodes: string[] | null) {
  if (!supabaseAdmin) throw new Error("Database service is unavailable.");
  let query = supabaseAdmin
    .from("fleet_challans")
    .select(
      "*"
    )
    .eq("company_id", companyId)
    .order("offense_date", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false });
  if (stationCodes) query = query.overlaps("recovery_station_codes", stationCodes.length ? stationCodes : ["__NONE__"]);
  const result = await readAllRows(query);
  if (result.error) throw new Error(result.error.message);
  const rows=(result.data??[]).map(mapFleetChallan);
  if (!rows.length) return rows;
  const contexts=await supabaseAdmin.rpc("fleet_challan_context_v1",{p_company:companyId,p_ids:rows.map(c=>c.id)});
  if(contexts.error) throw new Error(contexts.error.message);
  const byId=new Map<string,ChallanContext>((contexts.data??[]).map((r:any)=>[r.challan_id,r.context]));
  return rows.map(c=>({...c,context:byId.get(c.id)}));
}

export async function loadFleetChallan(companyId: string, challanId: string) {
  if (!supabaseAdmin) throw new Error("Database service is unavailable.");
  const result = await supabaseAdmin
    .from("fleet_challans")
    .select("*")
    .eq("company_id", companyId)
    .eq("id", challanId)
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  if (!result.data) throw new Error("Challan was not found.");
  const events = await supabaseAdmin
    .from("fleet_challan_events")
    .select("id,action,from_status,to_status,actor_name,note,created_at")
    .eq("company_id", companyId)
    .eq("challan_id", challanId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (events.error) throw new Error(events.error.message);
  const contexts=await supabaseAdmin.rpc("fleet_challan_context_v1",{p_company:companyId,p_ids:[challanId]});
  if(contexts.error) throw new Error(contexts.error.message);
  return {
    challan: {...mapFleetChallan(result.data),context:contexts.data?.[0]?.context as ChallanContext},
    events: (events.data ?? []).map((row): FleetChallanEvent => ({
      id: row.id,
      action: text(row.action),
      fromStatus: row.from_status,
      toStatus: row.to_status,
      actorName: text(row.actor_name) || "Fleet user",
      note: text(row.note),
      createdAt: row.created_at
    }))
  };
}

export function challanStatusLabel(status: string) {
  switch (status) {
    case "pending_review":
      return "Pending review";
    case "disputed":
      return "Disputed";
    case "approved_for_recovery":
      return "Approved for recovery";
    case "recovering":
      return "Recovering";
    case "recovered":
      return "Recovered";
    case "disposed":
      return "Disposed / closed";
    case "cancelled":
      return "Cancelled";
    case "paid_external":
      return "Paid outside DropX";
    default:
      return status;
  }
}

// Challan recovery lives on its OWN screen, separate from the NL/SLP recovery ledger.
export function teamOpsRecoveryHref(month: string | null, caseKey: string | null) {
  if (!month || !caseKey) return "https://ops.dropxlogistics.com/team-ops/losses/challan-recovery";
  const params = new URLSearchParams({ month, case: caseKey });
  return `https://ops.dropxlogistics.com/team-ops/losses/challan-recovery?${params.toString()}`;
}

export async function resolveFleetStationCodes(
  authorization: { isMasterOwner: boolean; hasAllLocationAccess: boolean; locationScopeIds: string[] },
  companyId: string
) {
  if (authorization.isMasterOwner || authorization.hasAllLocationAccess) return null;
  if (!supabaseAdmin || !authorization.locationScopeIds.length) return [] as string[];
  const { data, error } = await supabaseAdmin
    .from("stations")
    .select("station_code")
    .eq("company_id", companyId)
    .eq("is_active", true)
    .in("id", authorization.locationScopeIds);
  if (error) return [] as string[];
  return Array.from(
    new Set((data ?? []).map((row) => text(row.station_code).toUpperCase()).filter(Boolean))
  );
}
