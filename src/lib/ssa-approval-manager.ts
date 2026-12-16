import "server-only";

import {
  isOperationsHeadPerson,
  peopleOperationalRoleFamily,
  stationOperationsHeads,
  type LocationOperationalHierarchy,
  type OperationalHierarchyPerson
} from "./people-operational-hierarchy-core";
import { resolveConnectApproverUserId } from "@/lib/connect-approver-identity";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { loadActiveApprovalCovers } from "./approval-covers";
import { loadPeopleOperationalHierarchy } from "./people-operational-hierarchy";

export class SsaApprovalRoutingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsaApprovalRoutingError";
  }
}

function isStationSupportAssociate(designation: { code?: string | null; name?: string | null } | null | undefined) {
  const code = String(designation?.code ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (code === "SSA" || code === "PTSSA") return true;
  const name = String(designation?.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ");
  return name.includes("station support associate");
}

function pickStationCandidates(hierarchy?: LocationOperationalHierarchy) {
  const clusterManagers = hierarchy?.clusterManagers ?? [];
  const areaManagers = hierarchy?.areaOperationsManagers ?? [];
  const heads = stationOperationsHeads(hierarchy);
  return { clusterManagers, areaManagers, heads };
}

function uniquePeople(candidates: OperationalHierarchyPerson[]) {
  return [...new Map(candidates.map((candidate) => [candidate.personId, candidate])).values()];
}

/** SSA / PTSSA requests use the station's CLM, then AOM, then its mapped operations head.
 * This changes request ownership, never the person's organisational reporting line.
 * A mapped manager without a login is a configuration error, not permission to
 * fall back to a TL or an unrelated manager.
 */
export async function resolveSsaApprovalManager(input: {
  companyId: string;
  workerType: "employee" | "contractor";
  workerId: string;
  asOf?: string;
}) {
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

  let selected = pickStationCandidates(result.byLocation.get(stationId));
  let usedParent = false;
  if (!selected.clusterManagers.length && !selected.areaManagers.length && !selected.heads.length && stationIds[1]) {
    selected = pickStationCandidates(result.byLocation.get(stationIds[1]));
    usedParent = Boolean(selected.clusterManagers.length || selected.areaManagers.length || selected.heads.length);
  }

  let candidates = selected.clusterManagers.length
    ? selected.clusterManagers
    : selected.areaManagers.length
      ? selected.areaManagers
      : selected.heads;
  let unique = uniquePeople(candidates);
  let manager = unique[0];
  let resolvedViaPersonalLine = false;

  if (unique.length > 1) {
    // Several managers cover this station. The requester's own reporting line names
    // theirs; otherwise the manager most of the station reports to owns the request.
    // Only a genuine tie is left for People to settle — unless a unique Head of
    // Operations can take the seat when CLMs are evenly split.
    const own = await firstManagerInReportingLine(
      input.companyId,
      assignment.data.id,
      day,
      unique.map((candidate) => candidate.assignmentId)
    );
    const ownManager = own ? unique.find((candidate) => candidate.assignmentId === own) : undefined;
    if (ownManager) manager = ownManager;
    else if (unique[0].supportCount === unique[1].supportCount) {
      // Ambiguous peer CLMs/AOMs normally need People to settle. When the station
      // already has a single Head of Operations in its chain (common after a CLM
      // offboarding remaps to HLM), prefer that unique head instead of blocking.
      const hierarchy = result.byLocation.get(usedParent ? stationIds[1] : stationId);
      const headFallback = uniquePeople(
        (hierarchy?.reportingAuthorities ?? []).filter((person) => isOperationsHeadPerson(person))
      );
      if (headFallback.length === 1) {
        candidates = headFallback;
        unique = headFallback;
        manager = headFallback[0];
        selected = { clusterManagers: [], areaManagers: [], heads: headFallback };
      } else {
        throw new SsaApprovalRoutingError("More than one request approver is mapped to this station. Ask People to confirm its Cluster Manager or AOM.");
      }
    }
  }

  if (!manager) {
    // Station / mother-station map empty: use the first CLM, AOM or Head of
    // Operations on this person's own solid-line reporting chain.
    const personal = await firstOperationalManagerInReportingLine(input.companyId, assignment.data.id, day);
    if (personal) {
      manager = personal;
      resolvedViaPersonalLine = true;
      selected = {
        clusterManagers: peopleOperationalRoleFamily({
          id: personal.assignmentId,
          personId: personal.personId,
          displayName: personal.name,
          locationId: null,
          designationCode: personal.designationCode,
          designationName: personal.role,
          positionTitle: personal.role
        }) === "cluster_manager" ? [personal] : [],
        areaManagers: peopleOperationalRoleFamily({
          id: personal.assignmentId,
          personId: personal.personId,
          displayName: personal.name,
          locationId: null,
          designationCode: personal.designationCode,
          designationName: personal.role,
          positionTitle: personal.role
        }) === "aom" ? [personal] : [],
        heads: isOperationsHeadPerson(personal) ? [personal] : []
      };
    }
  }

  if (selected.heads.length > 1 && !selected.clusterManagers.length && !selected.areaManagers.length && !resolvedViaPersonalLine) {
    throw new SsaApprovalRoutingError("Multiple Heads of Operations are mapped to this station. Ask People to confirm the approver.");
  }

  if (!manager || manager.personId === engagement.data.person_id) {
    throw new SsaApprovalRoutingError("Map a Cluster Manager or Area Operations Manager, or confirm the station’s Head of Operations in People before submitting.");
  }
  const covers = await loadActiveApprovalCovers(input.companyId);
  const cover = covers.get(manager.personId);
  const acting = cover
    ? { personId: cover.personId, name: cover.name, assignmentId: manager.assignmentId, supportCount: manager.supportCount }
    : manager;
  if (acting.personId === engagement.data.person_id) {
    throw new SsaApprovalRoutingError("Map a Cluster Manager or Area Operations Manager, or confirm the station’s Head of Operations in People before submitting.");
  }
  const userId = await resolveConnectApproverUserId(input.companyId, acting.personId);
  if (!userId) throw new SsaApprovalRoutingError(`${acting.name} does not have an active One/People approval login. Ask People to complete the manager's access.`);

  const usingHead = Boolean(selected.heads.length && !selected.clusterManagers.length && !selected.areaManagers.length)
    || (resolvedViaPersonalLine && isOperationsHeadPerson(manager));
  const usingCluster = selected.clusterManagers.length > 0
    || (resolvedViaPersonalLine && peopleOperationalRoleFamily({
      id: manager.assignmentId,
      personId: manager.personId,
      displayName: manager.name,
      locationId: null,
      designationCode: manager.designationCode,
      designationName: manager.role,
      positionTitle: manager.role
    }) === "cluster_manager");

  return {
    ...acting,
    userId,
    isFallback: !usingCluster,
    approvalCode: usingHead ? (manager.designationCode || "HLM") : usingCluster ? "CLM" : "AOM",
    stepName: usingHead
      ? "Head of Operations approval"
      : usingCluster
        ? "Cluster Manager approval"
        : "Area Operations Manager approval",
    fallbackReason: cover
      ? `Acting cover for ${manager.name}`
      : usedParent
        ? "Mother station manager used because this sub-station has no mapped CLM, AOM or Head of Operations"
        : resolvedViaPersonalLine
          ? "Station map empty; used the requester’s People reporting line"
          : usingHead
            ? "Station reports to Head of Operations without a Cluster Manager or AOM"
            : usingCluster
              ? null
              : "No Cluster Manager mapped to this station"
  };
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
  day: string
): Promise<OperationalHierarchyPerson | null> {
  const seen = new Set<string>();
  let current: string | null = assignmentId;
  for (let depth = 0; current && depth < 16 && !seen.has(current); depth += 1) {
    seen.add(current);
    const relationship = await supabaseAdmin!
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
    ) continue;

    const [person, designation] = await Promise.all([
      supabaseAdmin!.from("hr_people").select("display_name,status")
        .eq("company_id", companyId).eq("id", managerEngagement.data.person_id).maybeSingle(),
      managerAssignment.data.designation_id
        ? supabaseAdmin!.from("designations").select("code,name")
          .eq("company_id", companyId).eq("id", managerAssignment.data.designation_id).maybeSingle()
        : Promise.resolve({ data: null, error: null })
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
