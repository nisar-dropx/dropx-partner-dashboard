import {
  resolveManagerChainForPersonIds,
  resolvePeopleOperationalHierarchy,
  resolveStationResponsibilityRoots,
  type LocationOperationalHierarchy,
  type OperationalHierarchyPerson,
  type PeopleHierarchyAssignment,
  type PeopleHierarchyRelationship
} from "./people-operational-hierarchy-core";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { readAllRows } from "./supabase-pagination";

type WorkAssignmentRow = {
  id: string;
  engagement_id: string;
  location_id: string | null;
  designation_id: string | null;
  position_title: string | null;
};

type EngagementRow = { id: string; person_id: string; status: string };
type PersonRow = { id: string; display_name: string; status: string };
type DesignationRow = { id: string; code: string | null; name: string | null };
type RelationshipRow = {
  subject_assignment_id: string;
  manager_assignment_id: string;
  effective_from: string;
};

function indiaToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

async function loadPeopleHierarchyGraph(companyId: string, day = indiaToday()) {
  if (!supabaseAdmin) return { assignments: [] as PeopleHierarchyAssignment[], relationships: [] as PeopleHierarchyRelationship[], error: "Supabase service role key is not configured." };
  const [assignmentsResult, engagementsResult, peopleResult, designationsResult, relationshipsResult] = await Promise.all([
    readAllRows(supabaseAdmin.from("hr_work_assignments")
      .select("id,engagement_id,location_id,designation_id,position_title")
      .eq("company_id", companyId).eq("is_primary", true)
      .lte("effective_from", day).or(`effective_to.is.null,effective_to.gte.${day}`).order("id")),
    readAllRows(supabaseAdmin.from("hr_engagements")
      .select("id,person_id,status")
      .eq("company_id", companyId).eq("status", "active")
      .lte("start_date", day).or(`end_date.is.null,end_date.gte.${day}`).order("id")),
    readAllRows(supabaseAdmin.from("hr_people")
      .select("id,display_name,status")
      .eq("company_id", companyId).eq("status", "active").order("id")),
    readAllRows(supabaseAdmin.from("designations")
      .select("id,code,name")
      .eq("company_id", companyId).eq("is_active", true).order("id")),
    readAllRows(supabaseAdmin.from("hr_reporting_relationships")
      .select("subject_assignment_id,manager_assignment_id,effective_from")
      .eq("company_id", companyId).eq("relationship_type", "solid_line").eq("is_primary", true)
      .lte("effective_from", day).or(`effective_to.is.null,effective_to.gte.${day}`)
      .order("effective_from", { ascending: false }).order("id"))
  ]);
  const error = assignmentsResult.error?.message || engagementsResult.error?.message || peopleResult.error?.message ||
    designationsResult.error?.message || relationshipsResult.error?.message || null;
  if (error) return { assignments: [] as PeopleHierarchyAssignment[], relationships: [] as PeopleHierarchyRelationship[], error };

  const engagements = new Map(((engagementsResult.data ?? []) as EngagementRow[]).map((row) => [row.id, row]));
  const people = new Map(((peopleResult.data ?? []) as PersonRow[]).map((row) => [row.id, row]));
  const designations = new Map(((designationsResult.data ?? []) as DesignationRow[]).map((row) => [row.id, row]));
  const assignments = ((assignmentsResult.data ?? []) as WorkAssignmentRow[]).flatMap((row) => {
    const engagement = engagements.get(row.engagement_id);
    const person = engagement ? people.get(engagement.person_id) : null;
    if (!engagement || !person) return [];
    const designation = row.designation_id ? designations.get(row.designation_id) : null;
    return [{
      id: row.id,
      personId: person.id,
      displayName: person.display_name,
      locationId: row.location_id,
      designationCode: designation?.code ?? null,
      designationName: designation?.name ?? null,
      positionTitle: row.position_title
    } satisfies PeopleHierarchyAssignment];
  });
  const relationships = ((relationshipsResult.data ?? []) as RelationshipRow[]).map((row) => ({
    subjectAssignmentId: row.subject_assignment_id,
    managerAssignmentId: row.manager_assignment_id
  } satisfies PeopleHierarchyRelationship));

  return { assignments, relationships, error: null as string | null };
}

/** Current, explicit People station responsibilities override stale local manager roots. */
async function loadStationResponsibilityRoots(companyId: string, locationIds: string[], assignments: PeopleHierarchyAssignment[]) {
  if (!supabaseAdmin) throw Error("Database unavailable.");
  const now = new Date().toISOString();
  const roles = await readAllRows(supabaseAdmin.from("station_responsibility_roles")
    .select("id").eq("company_id", companyId).eq("is_active", true)
    .eq("owning_product_code", "operations").order("id"));
  if (roles.error) throw Error(roles.error.message);
  if (!roles.data?.length) return new Map<string, string[]>();
  const responsibilities = await readAllRows(supabaseAdmin.from("station_responsibility_assignments")
    .select("station_id,assignment_id").eq("company_id", companyId).eq("is_primary", true)
    .in("station_id", locationIds).in("responsibility_role_id", roles.data.map((row) => row.id))
    .lte("effective_from", now).or(`effective_to.is.null,effective_to.gte.${now}`).order("id"));
  if (responsibilities.error) throw Error(responsibilities.error.message);
  const assignmentIds = [...new Set((responsibilities.data ?? []).map((row) => row.assignment_id).filter(Boolean))];
  if (!assignmentIds.length) return new Map<string, string[]>();
  // A responsibility can retain an old assignment ID after promotion. Only use
  // that record to identify the person; the graph supplies their current role.
  const historical = await readAllRows(supabaseAdmin.from("hr_work_assignments")
    .select("id,engagement_id").eq("company_id", companyId).in("id", assignmentIds).order("id"));
  if (historical.error) throw Error(historical.error.message);
  const engagementIds = [...new Set((historical.data ?? []).map((row) => row.engagement_id))];
  if (!engagementIds.length) return new Map<string, string[]>();
  // Only active engagements: an offboarded person's stale responsibility record
  // must not block the fallback to localRoots and the new manager's assignment.
  const engagements = await readAllRows(supabaseAdmin.from("hr_engagements")
    .select("id,person_id").eq("company_id", companyId).eq("status", "active").in("id", engagementIds).order("id"));
  if (engagements.error) throw Error(engagements.error.message);
  const personByEngagement = new Map((engagements.data ?? []).map((row) => [row.id, row.person_id]));
  const personByAssignment = new Map((historical.data ?? []).map((row) => [row.id, personByEngagement.get(row.engagement_id)]));
  return resolveStationResponsibilityRoots((responsibilities.data ?? []).flatMap((row) => {
    const personId = personByAssignment.get(row.assignment_id);
    return personId ? [{ stationId: row.station_id, personId }] : [];
  }), assignments);
}

export async function loadPeopleOperationalHierarchy(
  companyId: string,
  locationIds: string[],
  options: { includeStationResponsibilities?: boolean; asOf?: string } = {}
) {
  const empty = new Map<string, LocationOperationalHierarchy>();
  if (!supabaseAdmin || !locationIds.length) return { byLocation: empty, error: null as string | null };
  const graph = await loadPeopleHierarchyGraph(companyId, options.asOf);
  if (graph.error) return { byLocation: empty, error: graph.error };
  try {
    // People is the operational source of truth. Callers may explicitly opt
    // out for historical-only calculations, but current portal views must use
    // the station responsibility maintained from Managed locations.
    const roots = options.includeStationResponsibilities !== false
      ? await loadStationResponsibilityRoots(companyId, locationIds, graph.assignments)
      : undefined;
    return {
      byLocation: resolvePeopleOperationalHierarchy(locationIds, graph.assignments, graph.relationships, roots),
      error: null
    };
  } catch (error) {
    return { byLocation: empty, error: error instanceof Error ? error.message : "People station responsibilities could not be loaded." };
  }
}

/** Users whose Ops access includes this station (membership first, then profile scope). */
async function loadOpsScopedUserIdsForStation(companyId: string, stationId: string) {
  if (!supabaseAdmin) return [] as string[];
  const membershipResult = await supabaseAdmin
    .from("company_product_memberships")
    .select("user_id,has_all_location_access,location_scope_ids")
    .eq("company_id", companyId)
    .eq("product_code", "operations")
    .eq("is_active", true);
  if (membershipResult.error) return [];

  const fromMembership = [...new Set((membershipResult.data ?? [])
    .filter((row) => row.has_all_location_access || (row.location_scope_ids ?? []).includes(stationId))
    .map((row) => row.user_id)
    .filter(Boolean))];
  if (fromMembership.length) return fromMembership;

  const profilesResult = await supabaseAdmin
    .from("profiles")
    .select("id,location_scope_ids")
    .eq("company_id", companyId)
    .eq("is_active", true)
    .contains("location_scope_ids", [stationId]);
  if (profilesResult.error) return [];
  return (profilesResult.data ?? []).map((row) => row.id);
}

/**
 * When a station has no People roots (no TL/CM posted there), fall back to the
 * Ops-scoped Cluster Manager / AOM and their personal reporting line.
 */
export async function loadOpsScopedManagerReviewChain(companyId: string, stationId: string) {
  if (!supabaseAdmin) return { chain: [] as OperationalHierarchyPerson[], error: null as string | null };
  const scopedUserIds = await loadOpsScopedUserIdsForStation(companyId, stationId);
  if (!scopedUserIds.length) return { chain: [], error: null };

  const linksResult = await supabaseAdmin
    .from("hr_user_person_links")
    .select("person_id,user_id")
    .eq("company_id", companyId)
    .eq("status", "active")
    .in("user_id", scopedUserIds);
  if (linksResult.error) return { chain: [], error: linksResult.error.message };

  const personIds = [...new Set((linksResult.data ?? []).map((row) => row.person_id).filter(Boolean))];
  if (!personIds.length) return { chain: [], error: null };

  const graph = await loadPeopleHierarchyGraph(companyId);
  if (graph.error) return { chain: [], error: graph.error };
  return {
    chain: resolveManagerChainForPersonIds(personIds, graph.assignments, graph.relationships),
    error: null
  };
}

/** Advance-only fallback. Generic portal visibility or company-wide access is not approval authority. */
export async function loadPayAdvanceStation(companyId: string, stationId: string) {
  if (!supabaseAdmin || !stationId) throw Error("A station is required to route this advance.");
  const graph = await loadPeopleHierarchyGraph(companyId);
  if (graph.error) throw Error(graph.error);
  const roots = await loadStationResponsibilityRoots(companyId, [stationId], graph.assignments);
  const station = resolvePeopleOperationalHierarchy([stationId], graph.assignments, graph.relationships, roots).get(stationId)!;

  // Resolve only on demand, against the same dated People snapshot used for the station.
  async function scopedHead() {
    const people = [...new Set(graph.assignments.filter(a => a.designationCode?.trim().toUpperCase() === "HLM")
      .map(a => a.personId))];
    if (!people.length) return null;
    const links = await readAllRows(supabaseAdmin!.from("hr_user_person_links").select("person_id,user_id")
      .eq("company_id", companyId).eq("status", "active").in("person_id", people).order("id"));
    if (links.error) throw Error(links.error.message);
    const ids = [...new Set((links.data || []).map(l => l.user_id).filter(Boolean))];
    if (!ids.length) return null;
    const [memberships, profiles, location] = await Promise.all([
      supabaseAdmin!.from("company_product_memberships").select("user_id")
        .eq("company_id", companyId).eq("product_code", "operations").eq("is_active", true)
        .eq("has_all_location_access", false).in("user_id", ids).contains("location_scope_ids", [stationId]),
      supabaseAdmin!.from("profiles").select("id").eq("company_id", companyId).eq("is_active", true).in("id", ids),
      supabaseAdmin!.from("stations").select("id").eq("company_id", companyId).eq("id", stationId).eq("is_active", true).maybeSingle(),
    ]);
    if (memberships.error || profiles.error || location.error) throw Error("Could not verify station approval access. Please retry.");
    if (!location.data) return null;
    const active = new Set((profiles.data || []).map(p => p.id));
    const scoped = new Set((memberships.data || []).map(m => m.user_id));
    const matches = (links.data || []).filter(l => active.has(l.user_id) && scoped.has(l.user_id));
    if (matches.length > 1) throw Error("Multiple Heads of Last Mile have access to this station. Ask People to confirm the advance approver.");
    const match = matches[0];
    return match ? { personId: match.person_id, userId: match.user_id } : null;
  }
  return { station, scopedHead };
}
