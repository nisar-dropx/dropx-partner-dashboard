/**
 * Weekly roster manager stages follow the People operational line used by
 * performance reviews — not the station-floor Store/Station Manager seat.
 *
 * Last Mile: Cluster Manager → next reporting manager(s) → HR
 * Dark Store: City Manager → next reporting manager(s) → HR
 *   If no City Manager is mapped, Store Manager may start the chain.
 * Missing / unlinked / out-of-scope people are skipped; the walk continues.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  darkStoreReviewRole,
  darkStoreReviewTier,
  isDarkStoreStationRow,
  resolvePeopleReviewRoute,
  type PeopleReviewGraph,
  type ReviewPerson
} from "./people-review-route.ts";

export type RosterManagerStage = {
  userId: string;
  name: string;
  role: string;
  personId: string;
  assignmentId: string;
  designationId: string;
};

export type RosterManagerChain = {
  chain: RosterManagerStage[];
  error: string | null;
  darkStore: boolean;
};

const roleText = (person: ReviewPerson) =>
  ` ${`${person.code} ${person.role}`.toUpperCase().replace(/[^A-Z0-9]+/g, " ")} `;

function isStoreManagerSeat(person: ReviewPerson) {
  const text = roleText(person);
  if (darkStoreReviewRole(person)) return false;
  // Store / Shift Incharge run the floor — never a roster approval stage.
  if (/\b(STORE INCHARGE|STORE IN CHARGE|SHIFT INCHARGE|SHIFT IN CHARGE|SIC)\b/.test(text)) return false;
  return /\b(SRSM|SSM|SENIOR STORE MANAGER|SR STORE MANAGER)\b/.test(text)
    || /\bSTORE MANAGER\b/.test(text)
    || /\bSM\b/.test(text);
}

function isUsableApprover(person: ReviewPerson, stationId: string) {
  if (person.userIds.length !== 1) return false;
  if (!person.allLocations && !person.scopeIds.includes(stationId)) return false;
  return true;
}

function toStage(person: ReviewPerson): RosterManagerStage {
  return {
    userId: person.userIds[0],
    name: person.name,
    role: person.role,
    personId: person.personId,
    assignmentId: person.id,
    designationId: person.designationId
  };
}

function softStagesFromPeople(people: ReviewPerson[], stationId: string, requiredLevels: number) {
  const stages: RosterManagerStage[] = [];
  for (const person of people) {
    if (!isUsableApprover(person, stationId)) continue;
    if (stages.some((stage) => stage.userId === person.userIds[0] || stage.personId === person.personId)) continue;
    stages.push(toStage(person));
    if (stages.length >= requiredLevels) break;
  }
  return stages;
}

/**
 * Discover the intended People route even when some seats lack a login or
 * station scope — those seats are soft-skipped when building stages.
 */
function discoverRoutePeople(graph: PeopleReviewGraph, stationId: string, darkStore: boolean) {
  const patched: PeopleReviewGraph = {
    ...graph,
    people: graph.people.map((person) => ({
      ...person,
      userIds: person.userIds.length === 1 ? person.userIds : [`__discover__${person.id}`],
      allLocations: true,
      scopeIds: person.scopeIds.includes(stationId) ? person.scopeIds : [...person.scopeIds, stationId]
    }))
  };
  const review = resolvePeopleReviewRoute(patched, stationId, { darkStore });
  if (review.error || !review.chain.length) return null;
  const byId = new Map(graph.people.map((person) => [person.id, person]));
  return review.chain
    .map((stage) => byId.get(stage.assignmentId))
    .filter((person): person is ReviewPerson => Boolean(person));
}

function walkReportingPeople(graph: PeopleReviewGraph, root: ReviewPerson, darkStore: boolean) {
  const byId = new Map(graph.people.map((person) => [person.id, person]));
  const managers = new Map<string, string[]>();
  for (const edge of graph.relationships) {
    managers.set(edge.subjectId, [...(managers.get(edge.subjectId) ?? []), edge.managerId]);
  }
  const chain: ReviewPerson[] = [];
  const seen = new Set<string>();
  let current: ReviewPerson | undefined = root;
  while (current && !seen.has(current.id) && chain.length < 16) {
    seen.add(current.id);
    chain.push(current);
    if (darkStore && darkStoreReviewTier(current) === "rm") break;
    const nextIds = managers.get(current.id) ?? [];
    if (nextIds.length !== 1) break;
    current = byId.get(nextIds[0]);
  }
  return chain;
}

function darkStoreFallbackPeople(graph: PeopleReviewGraph, stationId: string) {
  const storeManagers = graph.people
    .filter((person) => isStoreManagerSeat(person)
      && (person.locationId === stationId || (person.managedScopeIds ?? person.scopeIds).includes(stationId)))
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));

  if (storeManagers.length) {
    for (const manager of storeManagers) {
      const walk = walkReportingPeople(graph, manager, true);
      const cityIndex = walk.findIndex((person) => darkStoreReviewTier(person) === "city");
      if (cityIndex >= 0) return walk.slice(cityIndex);
    }
    return walkReportingPeople(graph, storeManagers[0], true);
  }

  // No Store/City Manager — start at the first City/RM seat on any posted line.
  const locals = graph.people
    .filter((person) => person.locationId === stationId || (person.managedScopeIds ?? person.scopeIds).includes(stationId))
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  for (const local of locals) {
    const walk = walkReportingPeople(graph, local, true);
    const start = walk.findIndex((person) => darkStoreReviewRole(person));
    if (start >= 0) return walk.slice(start);
  }
  return [] as ReviewPerson[];
}

function preferOperationalPeople(people: ReviewPerson[], darkStore: boolean) {
  if (!darkStore) return people;
  if (people.some((person) => darkStoreReviewTier(person) === "city")) {
    return people.filter((person) => !isStoreManagerSeat(person));
  }
  return people;
}

/**
 * Resolve roster manager seats for a station from the People graph.
 * HR is appended by the caller when company policy requires it.
 */
export function resolveRosterManagerChain(
  graph: PeopleReviewGraph,
  stationId: string,
  requiredLevels: number
): RosterManagerChain {
  const levels = Math.max(1, Math.min(Number(requiredLevels) || 2, 4));
  const darkStore = Boolean(graph.darkStoreStationIds?.has(stationId));

  if (darkStore) {
    const discovered = discoverRoutePeople(graph, stationId, true) ?? [];
    const hasCity = discovered.some((person) => darkStoreReviewTier(person) === "city");
    // City Manager present → never start at Store Manager.
    // No City Manager → Store Manager → next reporting (RM/NH).
    const people = hasCity
      ? preferOperationalPeople(discovered, true)
      : darkStoreFallbackPeople(graph, stationId);
    const chain = softStagesFromPeople(people, stationId, levels);
    if (chain.length) return { chain, error: null, darkStore };
    return {
      chain: [],
      error: "No City Manager or Store Manager with an active OpsPulse login is mapped for this store in People.",
      darkStore
    };
  }

  const discovered = discoverRoutePeople(graph, stationId, false);
  if (discovered?.length) {
    const chain = softStagesFromPeople(discovered, stationId, levels);
    if (chain.length) return { chain, error: null, darkStore };
  }

  const review = resolvePeopleReviewRoute(graph, stationId, { darkStore });
  return {
    chain: [],
    error: review.error
      ?? "No Cluster Manager (or next reporting manager) with an active OpsPulse login is mapped for this station in People.",
    darkStore
  };
}

/**
 * Loads the people-review graph using the given Supabase client (no @/ alias),
 * then resolves the current roster approval chain for a location.
 * Used by Connect to re-route pending steps whose assigned approver has left.
 */
export async function loadRosterApprovalChainForLocation(
  db: SupabaseClient,
  companyId: string,
  locationId: string,
  requiredLevels: number
): Promise<{ chain: { userId: string; name: string }[]; error: string | null }> {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const effective = (q: any) => q.lte("effective_from", today).or(`effective_to.is.null,effective_to.gte.${today}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function all(query: any): Promise<Array<Record<string, unknown>>> {
    const rows: Array<Record<string, unknown>> = [];
    for (let offset = 0; ; offset += 1000) {
      const result = await query.range(offset, offset + 999);
      if (result.error) throw new Error(`People routing unavailable: ${result.error.message}`);
      rows.push(...(result.data ?? []));
      if ((result.data ?? []).length < 1000) return rows;
    }
  }

  const [assignments, engagements, people, designations, mappings, relationships, links, profiles, memberships, oversight, stations, managedScopes] = await Promise.all([
    all(effective(db.from("hr_work_assignments").select("id,engagement_id,location_id,designation_id,position_title").eq("company_id", companyId).eq("is_primary", true))),
    all(db.from("hr_engagements").select("id,person_id").eq("company_id", companyId).eq("status", "active").lte("start_date", today).or(`end_date.is.null,end_date.gte.${today}`)),
    all(db.from("hr_people").select("id,display_name").eq("company_id", companyId).eq("status", "active")),
    all(db.from("designations").select("id,code,name").eq("company_id", companyId).eq("is_active", true)),
    all(db.from("hr_designation_mappings").select("designation_id,can_be_reporting_manager").eq("company_id", companyId)),
    all(effective(db.from("hr_reporting_relationships").select("id,subject_assignment_id,manager_assignment_id").eq("company_id", companyId).eq("is_primary", true).eq("relationship_type", "solid_line"))),
    all(db.from("hr_user_person_links").select("id,person_id,user_id").eq("company_id", companyId).eq("status", "active")),
    all(db.from("profiles").select("id").eq("company_id", companyId).eq("is_active", true)),
    all(db.from("company_product_memberships").select("id,user_id,has_all_location_access,location_scope_ids").eq("company_id", companyId).eq("product_code", "operations").eq("is_active", true)),
    all(db.from("ops_performance_review_oversight_roles").select("id,match_text").eq("company_id", companyId).eq("is_active", true).eq("tier", "full")),
    all(db.from("stations").select("id,parent_station_id,station_code,station_name,providers!stations_provider_id_fkey(code,name),location_models(code,name)").eq("company_id", companyId)),
    all(db.from("people_person_access_scopes").select("person_id,location_scope_ids").eq("company_id", companyId))
  ]);

  const managedScopeByPerson = new Map(managedScopes.map((r) => [String(r.person_id), (r.location_scope_ids as string[]) ?? []]));
  const engagementById = new Map(engagements.map((r) => [String(r.id), r]));
  const personById = new Map(people.map((r) => [String(r.id), r]));
  const designationById = new Map(designations.map((r) => [String(r.id), r]));
  const managerIds = new Set(mappings.filter((r) => r.can_be_reporting_manager).map((r) => String(r.designation_id)));
  const activeUsers = new Set(profiles.map((r) => String(r.id)));
  const normalized = (value: string) => ` ${String(value).toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim()} `;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const graph: PeopleReviewGraph = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    people: (assignments as any[]).flatMap((a: any) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const engagement: any = engagementById.get(String(a.engagement_id));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const person: any = engagement && personById.get(String(engagement.person_id));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const designation: any = designationById.get(String(a.designation_id));
      if (!person || !designation) return [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const personLinks = (links as any[]).filter((l: any) => String(l.person_id) === String(person.id) && activeUsers.has(String(l.user_id)));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const access = (memberships as any[]).filter((m: any) => personLinks.some((l: any) => String(l.user_id) === String(m.user_id)));
      const label = normalized(`${designation.code} ${designation.name}`);
      return [{
        id: String(a.id), personId: String(person.id), name: String(person.display_name),
        designationId: String(designation.id),
        code: String(designation.code ?? ""), role: String(designation.name || a.position_title || "Reporting manager"),
        locationId: a.location_id ? String(a.location_id) : null,
        managedScopeIds: managedScopeByPerson.get(String(person.id)) ?? [],
        canManage: managerIds.has(String(designation.id)),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        oversight: (oversight as any[]).some((o: any) => o.match_text && String(o.match_text).trim() && label.includes(normalized(String(o.match_text)))),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        userIds: [...new Set(personLinks.filter((l: any) => access.some((m: any) => String(m.user_id) === String(l.user_id))).map((l: any) => String(l.user_id)))],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        scopeIds: [...new Set((access as any[]).flatMap((m: any) => (m.location_scope_ids ?? []) as string[]))],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        allLocations: (access as any[]).some((m: any) => m.has_all_location_access)
      } as ReviewPerson];
    }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    relationships: (relationships as any[]).map((r: any) => ({ subjectId: String(r.subject_assignment_id), managerId: String(r.manager_assignment_id) })),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    parentStationById: new Map((stations as any[]).filter((r: any) => r.parent_station_id).map((r: any) => [String(r.id), String(r.parent_station_id)])),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    darkStoreStationIds: new Set((stations as any[]).filter((r: any) => isDarkStoreStationRow(r)).map((r: any) => String(r.id)))
  };

  const resolved = resolveRosterManagerChain(graph, locationId, requiredLevels);
  return { chain: resolved.chain.map((s) => ({ userId: s.userId, name: s.name })), error: resolved.error };
}
