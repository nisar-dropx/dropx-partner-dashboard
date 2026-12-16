import "server-only";

import { isHrPeopleDesignation } from "@/lib/approval-designation-labels";
import { resolveConnectApproverUserId } from "@/lib/connect-approver-identity";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { loadActiveApprovalCovers } from "./approval-covers";
import {
  isOperationsHeadPerson,
  peopleOperationalRoleFamily,
  stationOperationsHeads,
  type LocationOperationalHierarchy,
  type OperationalHierarchyPerson
} from "./people-operational-hierarchy-core";
import { loadPeopleOperationalHierarchy } from "./people-operational-hierarchy";

export class SsaApprovalRoutingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsaApprovalRoutingError";
  }
}

type ResolvedApprover = {
  personId: string;
  name: string;
  assignmentId: string;
  supportCount: number;
  userId: string;
  isFallback: boolean;
  approvalCode: string;
  stepName: string;
  fallbackReason: string | null;
};

type CoverMap = Awaited<ReturnType<typeof loadActiveApprovalCovers>>;

function isStationSupportAssociate(designation: { code?: string | null; name?: string | null } | null | undefined) {
  const code = String(designation?.code ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (code === "SSA" || code === "PTSSA") return true;
  const name = String(designation?.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ");
  return name.includes("station support associate");
}

function uniquePeople(candidates: OperationalHierarchyPerson[]) {
  return [...new Map(candidates.map((candidate) => [candidate.personId, candidate])).values()];
}

function pickStationTiers(hierarchy?: LocationOperationalHierarchy) {
  const clusterManagers = hierarchy?.clusterManagers ?? [];
  const areaManagers = hierarchy?.areaOperationsManagers ?? [];
  const heads = stationOperationsHeads(hierarchy);
  const headFallback = uniquePeople(
    (hierarchy?.reportingAuthorities ?? []).filter((person) => isOperationsHeadPerson(person))
  );
  return { clusterManagers, areaManagers, heads, headFallback };
}

function familyOf(person: OperationalHierarchyPerson) {
  return peopleOperationalRoleFamily({
    id: person.assignmentId,
    personId: person.personId,
    displayName: person.name,
    locationId: null,
    designationCode: person.designationCode,
    designationName: person.role,
    positionTitle: person.role
  });
}

/** Prefer a usable candidate: never the requester, honour covers, require an active login. */
async function firstUsableApprover(
  companyId: string,
  candidates: OperationalHierarchyPerson[],
  requesterPersonId: string,
  covers: CoverMap
) {
  for (const candidate of uniquePeople(candidates)) {
    if (candidate.personId === requesterPersonId) continue;
    const cover = covers.get(candidate.personId);
    const acting = cover
      ? {
          personId: cover.personId,
          name: cover.name,
          assignmentId: candidate.assignmentId,
          supportCount: candidate.supportCount,
          designationCode: candidate.designationCode,
          role: candidate.role,
          minDepth: candidate.minDepth
        }
      : candidate;
    if (acting.personId === requesterPersonId) continue;
    const userId = await resolveConnectApproverUserId(companyId, acting.personId);
    if (!userId) continue;
    return {
      manager: candidate,
      acting: {
        personId: acting.personId,
        name: acting.name,
        assignmentId: acting.assignmentId,
        supportCount: acting.supportCount
      },
      userId,
      coverName: cover ? candidate.name : null
    };
  }
  return null;
}

function finishApprover(
  usable: NonNullable<Awaited<ReturnType<typeof firstUsableApprover>>>,
  meta: { approvalCode: string; stepName: string; isFallback: boolean; fallbackReason: string | null }
): ResolvedApprover {
  return {
    ...usable.acting,
    userId: usable.userId,
    isFallback: meta.isFallback,
    approvalCode: meta.approvalCode,
    stepName: meta.stepName,
    fallbackReason: usable.coverName
      ? `Acting cover for ${usable.coverName}`
      : meta.fallbackReason
  };
}

/**
 * SSA / PTSSA requests use the station's CLM, then AOM, then Head of Operations,
 * then the requester's own reporting line. Self-approval is never assigned. When
 * every operational seat fails, fall back to any company HR seat (shared pool).
 */
export async function resolveSsaApprovalManager(input: {
  companyId: string;
  workerType: "employee" | "contractor";
  workerId: string;
  asOf?: string;
}): Promise<ResolvedApprover | null> {
  if (!supabaseAdmin) throw new Error("Database configuration is missing.");
  const day = input.asOf ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const engagement = await supabaseAdmin.from("hr_engagements").select("id,person_id")
    .eq("company_id", input.companyId).eq("worker_type", input.workerType)
    .eq(input.workerType === "employee" ? "employee_id" : "contractor_id", input.workerId)
    .eq("status", "active").lte("start_date", day).or(`end_date.is.null,end_date.gte.${day}`)
    .order("start_date", { ascending: false }).limit(1).maybeSingle();
  if (engagement.error) throw new Error(engagement.error.message);
  if (!engagement.data) return null;
  const assignment = await supabaseAdmin.from("hr_work_assignments").select("id,designation_id,location_id")
    .eq("company_id", input.companyId).eq("engagement_id", engagement.data.id).eq("is_primary", true)
    .lte("effective_from", day).or(`effective_to.is.null,effective_to.gte.${day}`)
    .order("effective_from", { ascending: false }).limit(1).maybeSingle();
  if (assignment.error) throw new Error(assignment.error.message);
  if (!assignment.data?.designation_id) return null;
  const designation = await supabaseAdmin.from("designations").select("code,name")
    .eq("company_id", input.companyId).eq("id", assignment.data.designation_id).maybeSingle();
  if (designation.error) throw new Error(designation.error.message);
  if (!isStationSupportAssociate(designation.data)) return null;

  const stationId = assignment.data.location_id;
  if (!stationId) throw new SsaApprovalRoutingError("Map a station to this SSA assignment before submitting the request.");

  const stationIds = [stationId];
  const parent = await supabaseAdmin.from("stations").select("parent_station_id")
    .eq("company_id", input.companyId).eq("id", stationId).maybeSingle();
  if (parent.error) throw new Error(parent.error.message);
  if (parent.data?.parent_station_id && parent.data.parent_station_id !== stationId) {
    stationIds.push(parent.data.parent_station_id);
  }

  const result = await loadPeopleOperationalHierarchy(input.companyId, stationIds, {
    includeStationResponsibilities: true,
    asOf: day
  });
  if (result.error) throw new SsaApprovalRoutingError(result.error);

  const covers = await loadActiveApprovalCovers(input.companyId);
  const requesterPersonId = engagement.data.person_id;

  let tiers = pickStationTiers(result.byLocation.get(stationId));
  let usedParent = false;
  if (!tiers.clusterManagers.length && !tiers.areaManagers.length && !tiers.heads.length && stationIds[1]) {
    const parentTiers = pickStationTiers(result.byLocation.get(stationIds[1]));
    if (parentTiers.clusterManagers.length || parentTiers.areaManagers.length || parentTiers.heads.length) {
      tiers = parentTiers;
      usedParent = true;
    }
  }

  const tryTier = async (
    candidates: OperationalHierarchyPerson[],
    meta: { approvalCode: string; stepName: string; isFallback: boolean; fallbackReason: string | null }
  ) => {
    const usable = await firstUsableApprover(input.companyId, candidates, requesterPersonId, covers);
    return usable ? finishApprover(usable, meta) : null;
  };

  // 1) Unique / disambiguated Cluster Managers
  if (tiers.clusterManagers.length) {
    const unique = uniquePeople(tiers.clusterManagers);
    let chosen = unique;
    if (unique.length > 1) {
      const own = await firstManagerInReportingLine(
        input.companyId,
        assignment.data.id,
        day,
        unique.map((candidate) => candidate.assignmentId)
      );
      const ownManager = own ? unique.find((candidate) => candidate.assignmentId === own) : undefined;
      if (ownManager) chosen = [ownManager];
      else if (unique[0].supportCount === unique[1].supportCount) {
        // Ambiguous peer CLMs: try HLM on the station chain, else keep trying lower tiers / HR.
        chosen = [];
      } else {
        chosen = [unique[0]];
      }
    }
    if (chosen.length) {
      const resolved = await tryTier(chosen, {
        approvalCode: "CLM",
        stepName: "Cluster Manager approval",
        isFallback: false,
        fallbackReason: usedParent
          ? "Mother station manager used because this sub-station has no mapped CLM, AOM or Head of Operations"
          : null
      });
      if (resolved) return resolved;
    }
    if (!chosen.length && tiers.headFallback.length === 1) {
      const resolved = await tryTier(tiers.headFallback, {
        approvalCode: tiers.headFallback[0].designationCode || "HLM",
        stepName: "Head of Operations approval",
        isFallback: true,
        fallbackReason: "Ambiguous Cluster Managers; used the station’s Head of Operations"
      });
      if (resolved) return resolved;
    }
  }

  // 2) Area Operations Managers
  if (tiers.areaManagers.length) {
    const resolved = await tryTier(tiers.areaManagers, {
      approvalCode: "AOM",
      stepName: "Area Operations Manager approval",
      isFallback: true,
      fallbackReason: usedParent
        ? "Mother station manager used because this sub-station has no mapped CLM, AOM or Head of Operations"
        : "No Cluster Manager mapped to this station"
    });
    if (resolved) return resolved;
  }

  // 3) Mapped Head of Operations / Last Mile
  if (tiers.heads.length === 1 || (tiers.heads.length > 1 && uniquePeople(tiers.heads).length === 1)) {
    const resolved = await tryTier(tiers.heads, {
      approvalCode: tiers.heads[0].designationCode || "HLM",
      stepName: "Head of Operations approval",
      isFallback: true,
      fallbackReason: usedParent
        ? "Mother station manager used because this sub-station has no mapped CLM, AOM or Head of Operations"
        : "Station reports to Head of Operations without a Cluster Manager or AOM"
    });
    if (resolved) return resolved;
  }

  // 4) Requester's own solid-line reporting chain (CLM / AOM / HLM only)
  const personal = await firstOperationalManagerInReportingLine(input.companyId, assignment.data.id, day, requesterPersonId);
  if (personal) {
    const family = familyOf(personal);
    const usingHead = isOperationsHeadPerson(personal);
    const resolved = await tryTier([personal], {
      approvalCode: usingHead ? (personal.designationCode || "HLM") : family === "cluster_manager" ? "CLM" : "AOM",
      stepName: usingHead
        ? "Head of Operations approval"
        : family === "cluster_manager"
          ? "Cluster Manager approval"
          : "Area Operations Manager approval",
      isFallback: family !== "cluster_manager",
      fallbackReason: "Station map empty; used the requester’s People reporting line"
    });
    if (resolved) return resolved;
  }

  // 5) Final safety net — any company HR seat (shared inbox). Never self-approve.
  const hr = await resolveCompanyHrApprover(input.companyId, day, requesterPersonId, covers);
  if (hr) return hr;

  throw new SsaApprovalRoutingError(
    "No Cluster Manager, Area Operations Manager, Head of Operations or HR with an active approval login is available for this station. Ask People to complete the approval route."
  );
}

async function resolveCompanyHrApprover(
  companyId: string,
  day: string,
  requesterPersonId: string,
  covers: CoverMap
): Promise<ResolvedApprover | null> {
  if (!supabaseAdmin) return null;
  const designations = await supabaseAdmin.from("designations").select("id,code,name")
    .eq("company_id", companyId).eq("is_active", true);
  if (designations.error) throw new Error(designations.error.message);
  const hrDesignationIds = (designations.data ?? [])
    .filter((row) => isHrPeopleDesignation({ name: String(row.name ?? ""), code: row.code }))
    .map((row) => row.id);
  if (!hrDesignationIds.length) return null;

  const assignments = await supabaseAdmin.from("hr_work_assignments")
    .select("id,engagement_id,designation_id,position_title")
    .eq("company_id", companyId).eq("is_primary", true).in("designation_id", hrDesignationIds)
    .lte("effective_from", day).or(`effective_to.is.null,effective_to.gte.${day}`)
    .limit(200);
  if (assignments.error) throw new Error(assignments.error.message);

  const candidates: OperationalHierarchyPerson[] = [];
  for (const row of assignments.data ?? []) {
    const engagement = await supabaseAdmin.from("hr_engagements").select("person_id,status,start_date,end_date")
      .eq("company_id", companyId).eq("id", row.engagement_id).maybeSingle();
    if (engagement.error) throw new Error(engagement.error.message);
    if (
      !engagement.data
      || engagement.data.status !== "active"
      || engagement.data.start_date > day
      || (engagement.data.end_date && engagement.data.end_date < day)
      || engagement.data.person_id === requesterPersonId
    ) continue;
    const person = await supabaseAdmin.from("hr_people").select("display_name,status")
      .eq("company_id", companyId).eq("id", engagement.data.person_id).maybeSingle();
    if (person.error) throw new Error(person.error.message);
    if (!person.data || person.data.status !== "active") continue;
    const designation = (designations.data ?? []).find((item) => item.id === row.designation_id);
    candidates.push({
      assignmentId: row.id,
      personId: engagement.data.person_id,
      name: person.data.display_name,
      role: String(designation?.name || row.position_title || designation?.code || "HR").trim(),
      designationCode: designation?.code ?? null,
      supportCount: 1,
      minDepth: 0
    });
  }

  candidates.sort((left, right) => left.name.localeCompare(right.name) || left.personId.localeCompare(right.personId));
  const usable = await firstUsableApprover(companyId, candidates, requesterPersonId, covers);
  if (!usable) return null;
  // One login is stored on the step for notifications/RPC; every HR still sees
  // the same pending item via the shared HR leave pool in the approvals inbox.
  return finishApprover(usable, {
    approvalCode: usable.manager.designationCode || "HR",
    stepName: "HR approval",
    isFallback: true,
    fallbackReason: "No station Cluster Manager, AOM or Head of Operations was available; routed to HR (shared pool)"
  });
}

async function firstManagerInReportingLine(companyId: string, assignmentId: string, day: string, candidateAssignmentIds: string[]) {
  const candidates = new Set(candidateAssignmentIds);
  const seen = new Set<string>();
  let current: string | null = assignmentId;
  for (let depth = 0; current && depth < 16 && !seen.has(current); depth += 1) {
    seen.add(current);
    const relationship: { data: { manager_assignment_id: string | null } | null; error: { message: string } | null } = await supabaseAdmin!
      .from("hr_reporting_relationships").select("manager_assignment_id")
      .eq("company_id", companyId).eq("subject_assignment_id", current)
      .eq("relationship_type", "solid_line").eq("is_primary", true)
      .lte("effective_from", day).or(`effective_to.is.null,effective_to.gte.${day}`)
      .order("effective_from", { ascending: false }).limit(1).maybeSingle();
    if (relationship.error) throw new Error(relationship.error.message);
    current = relationship.data?.manager_assignment_id ?? null;
    if (current && candidates.has(current)) return current;
  }
  return null;
}

async function firstOperationalManagerInReportingLine(
  companyId: string,
  assignmentId: string,
  day: string,
  requesterPersonId: string
): Promise<OperationalHierarchyPerson | null> {
  const seen = new Set<string>();
  let current: string | null = assignmentId;
  for (let depth = 0; current && depth < 16 && !seen.has(current); depth += 1) {
    seen.add(current);
    const relationship: { data: { manager_assignment_id: string | null } | null; error: { message: string } | null } = await supabaseAdmin!
      .from("hr_reporting_relationships").select("manager_assignment_id")
      .eq("company_id", companyId).eq("subject_assignment_id", current)
      .eq("relationship_type", "solid_line").eq("is_primary", true)
      .lte("effective_from", day).or(`effective_to.is.null,effective_to.gte.${day}`)
      .order("effective_from", { ascending: false }).limit(1).maybeSingle();
    if (relationship.error) throw new Error(relationship.error.message);
    current = relationship.data?.manager_assignment_id ?? null;
    if (!current) return null;

    const managerAssignment = await supabaseAdmin!
      .from("hr_work_assignments")
      .select("id,engagement_id,designation_id,position_title,effective_from,effective_to")
      .eq("company_id", companyId).eq("id", current).maybeSingle();
    if (managerAssignment.error) throw new Error(managerAssignment.error.message);
    if (
      !managerAssignment.data
      || managerAssignment.data.effective_from > day
      || (managerAssignment.data.effective_to && managerAssignment.data.effective_to < day)
    ) continue;

    const managerEngagement = await supabaseAdmin!
      .from("hr_engagements").select("person_id,status,start_date,end_date")
      .eq("company_id", companyId).eq("id", managerAssignment.data.engagement_id).maybeSingle();
    if (managerEngagement.error) throw new Error(managerEngagement.error.message);
    if (
      !managerEngagement.data
      || managerEngagement.data.status !== "active"
      || managerEngagement.data.start_date > day
      || (managerEngagement.data.end_date && managerEngagement.data.end_date < day)
      || managerEngagement.data.person_id === requesterPersonId
    ) continue;

    const [person, designation] = await Promise.all([
      supabaseAdmin!.from("hr_people").select("display_name,status")
        .eq("company_id", companyId).eq("id", managerEngagement.data.person_id).maybeSingle(),
      managerAssignment.data.designation_id
        ? supabaseAdmin!.from("designations").select("code,name")
          .eq("company_id", companyId).eq("id", managerAssignment.data.designation_id).maybeSingle()
        : Promise.resolve({ data: null as { code: string | null; name: string | null } | null, error: null })
    ]);
    if (person.error) throw new Error(person.error.message);
    if (designation.error) throw new Error(designation.error.message);
    if (!person.data || person.data.status !== "active") continue;

    const family = peopleOperationalRoleFamily({
      id: managerAssignment.data.id,
      personId: managerEngagement.data.person_id,
      displayName: person.data.display_name,
      locationId: null,
      designationCode: designation.data?.code ?? null,
      designationName: designation.data?.name ?? null,
      positionTitle: managerAssignment.data.position_title
    });
    const head = isOperationsHeadPerson({
      designationCode: designation.data?.code ?? null,
      role: designation.data?.name || managerAssignment.data.position_title,
      name: person.data.display_name
    });
    if (family !== "cluster_manager" && family !== "aom" && !head) continue;

    return {
      assignmentId: managerAssignment.data.id,
      personId: managerEngagement.data.person_id,
      name: person.data.display_name,
      role: String(designation.data?.name || managerAssignment.data.position_title || designation.data?.code || "Manager").trim(),
      designationCode: designation.data?.code ?? null,
      supportCount: 1,
      minDepth: depth + 1
    };
  }
  return null;
}
