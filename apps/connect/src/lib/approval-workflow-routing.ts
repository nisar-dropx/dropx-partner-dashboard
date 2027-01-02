import "server-only";
import { resolveSsaApprovalManager } from "../../../../src/lib/ssa-approval-manager";

// NOTE: This resolver is hand-duplicated in two other places that read the same
// hr_approval_workflow_routes/designations tables against the shared database:
//   - dropx-hrms/src/lib/approval-workflow-routing.ts
//   - dropx-partner-dashboard/src/lib/approval-workflow-routing.ts (used by ops-pulse rostering)
// The three copies have already diverged in features (this one has
// allowMissingApprovers/reportingChainOnly; HRMS's has the senior-head-skip logic; the root
// one has neither). Any behavioral change here (routing rules, new designation flags, etc.)
// must be applied to all three by hand until they're consolidated into one shared package.
import { selectApprovalRoute } from "./approval-workflow-routing-core";
import { isHrHeadDesignation, isTeamLeadDesignation } from "./approval-designation-labels";
import { resolveConnectApproverUserId } from "./connect-approver-identity";
import { supabaseAdmin } from "./supabase-admin";

export type ConfiguredApprovalStep = {
  step_name: string;
  approver_user_id: string;
  approver_person_id: string;
  approver_name: string;
  route_id: string;
  resolved_via: "configured_designation" | "delegation" | "fallback";
  original_approver_person_id: string | null;
  fallback_reason: string | null;
};

type Route = {
  id: string; route_name: string; workflow_code: string | null; location_id: string | null; requester_person_id: string | null;
  level_1_designation_id: string; level_1_search_scope: SearchScope; level_1_fallback_mode: FallbackMode; level_1_fallback_person_id: string | null;
  level_2_required: boolean; level_2_designation_id: string | null; level_2_search_scope: SearchScope; level_2_fallback_mode: FallbackMode; level_2_fallback_person_id: string | null;
  hr_final_required: boolean; hr_final_designation_id: string | null; hr_final_search_scope: SearchScope; hr_final_fallback_mode: FallbackMode; hr_final_fallback_person_id: string | null;
  priority: number;
};
type SearchScope = "reporting_chain" | "immediate_reporting_manager" | "manager_above_team_lead" | "same_location" | "same_cluster" | "same_region";
type FallbackMode = "target_reporting_manager" | "next_reporting_manager" | "same_designation_location" | "same_designation_cluster" | "same_designation_region" | "specific_person" | "block";
type Candidate = {
  assignmentId: string; engagementId: string; personId: string; designationId: string | null;
  locationId: string | null; positionTitle: string; workerType: "employee" | "contractor";
  employeeId: string | null; contractorId: string | null; chainIndex: number;
};

function db() {
  if (!supabaseAdmin) throw new Error("Database configuration is missing.");
  return supabaseAdmin;
}

function indiaToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function firstRelation<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

function isDarkStoreModel(
  model: { code?: string | null; name?: string | null } | null,
  provider: { code?: string | null; name?: string | null } | null
) {
  const modelName = String(model?.name ?? model?.code ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
  const providerName = String(provider?.name ?? provider?.code ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
  const blended = `${providerName} ${modelName}`;
  return modelName === "NOW"
    || modelName === "AMAZON NOW"
    || modelName.includes("AMAZON NOW")
    || blended.includes("AMAZON NOW")
    || (providerName.includes("AMAZON") && modelName === "NOW");
}

async function requesterIsDarkStore(companyId: string, locationId: string | null) {
  if (!locationId) return false;
  const station = await db().from("stations").select("location_model_id,location_models(code,name),providers(code,name)")
    .eq("company_id", companyId).eq("id", locationId).maybeSingle();
  if (station.error) throw new Error(station.error.message);
  if (!station.data) return false;
  let model = firstRelation(station.data.location_models as { code?: string | null; name?: string | null } | { code?: string | null; name?: string | null }[] | null);
  const provider = firstRelation(station.data.providers as { code?: string | null; name?: string | null } | { code?: string | null; name?: string | null }[] | null);
  if (!model && station.data.location_model_id) {
    const fallback = await db().from("location_models").select("code,name")
      .eq("company_id", companyId).eq("id", station.data.location_model_id).maybeSingle();
    if (fallback.error) throw new Error(fallback.error.message);
    model = fallback.data;
  }
  return isDarkStoreModel(model, provider);
}

async function activeWorkerAssignment(companyId: string, workerType: "employee" | "contractor", workerId: string, asOf: string) {
  const workerColumn = workerType === "employee" ? "employee_id" : "contractor_id";
  const engagement = await db().from("hr_engagements").select("id,person_id,worker_type,employee_id,contractor_id,status")
    .eq("company_id", companyId).eq("worker_type", workerType).eq(workerColumn, workerId).eq("status", "active")
    .order("start_date", { ascending: false }).limit(1).maybeSingle();
  if (engagement.error || !engagement.data) throw new Error(engagement.error?.message ?? "The requester does not have an active People engagement.");
  const assignment = await db().from("hr_work_assignments").select("id,engagement_id,designation_id,location_id,position_title,effective_from,effective_to")
    .eq("company_id", companyId).eq("engagement_id", engagement.data.id).eq("is_primary", true)
    .lte("effective_from", asOf).or(`effective_to.is.null,effective_to.gte.${asOf}`)
    .order("effective_from", { ascending: false }).limit(1).maybeSingle();
  if (assignment.error || !assignment.data) throw new Error(assignment.error?.message ?? "The requester does not have an active People assignment.");
  return { engagement: engagement.data, assignment: assignment.data };
}

async function matchingRoute(companyId: string, workflowCode: string, requesterDesignationId: string | null, requesterPersonId: string, locationId: string | null): Promise<Route | null> {
  if (!requesterDesignationId) return null;
  const result = await db().from("hr_approval_workflow_routes").select("id,route_name,workflow_code,requester_person_id,location_id,level_1_designation_id,level_1_search_scope,level_1_fallback_mode,level_1_fallback_person_id,level_2_required,level_2_designation_id,level_2_search_scope,level_2_fallback_mode,level_2_fallback_person_id,hr_final_required,hr_final_designation_id,hr_final_search_scope,hr_final_fallback_mode,hr_final_fallback_person_id,priority")
    .eq("company_id", companyId).eq("requester_designation_id", requesterDesignationId).eq("is_active", true);
  if (result.error) {
    if (/does not exist|schema cache/i.test(result.error.message)) return null;
    throw new Error(result.error.message);
  }
  return selectApprovalRoute((result.data ?? []) as Route[], workflowCode, locationId, requesterPersonId);
}

async function candidateFromAssignment(companyId: string, assignment: { id: string; engagement_id: string; designation_id: string | null; location_id: string | null; position_title: string }, chainIndex: number): Promise<Candidate | null> {
  const engagement = await db().from("hr_engagements").select("id,person_id,worker_type,employee_id,contractor_id,status")
    .eq("company_id", companyId).eq("id", assignment.engagement_id).maybeSingle();
  if (engagement.error) throw new Error(engagement.error.message);
  if (!engagement.data) return null;
  return {
    assignmentId: assignment.id, engagementId: engagement.data.id, personId: engagement.data.person_id,
    designationId: assignment.designation_id, locationId: assignment.location_id, positionTitle: assignment.position_title,
    workerType: engagement.data.worker_type as "employee" | "contractor", employeeId: engagement.data.employee_id,
    contractorId: engagement.data.contractor_id, chainIndex
  };
}

async function designationLabels(companyId: string, designationIds: string[]) {
  const unique = [...new Set(designationIds.filter(Boolean))];
  if (!unique.length) return new Map<string, { name: string; code: string | null }>();
  const result = await db().from("designations").select("id,name,code").eq("company_id", companyId).in("id", unique);
  if (result.error) throw new Error(result.error.message);
  return new Map((result.data ?? []).map((item) => [item.id, { name: item.name, code: item.code }]));
}

/**
 * Designations HR has marked "require HR review immediately before this
 * approver, and this approver's step becomes the request's final step".
 * Set from the HRMS Approval Workflow Master screen
 * (designations.requires_hr_precheck_and_finalizes) — never hardcoded to a
 * specific designation name (e.g. Business Head).
 */
async function hrPrecheckFinalizeDesignations(companyId: string, designationIds: string[]) {
  const unique = [...new Set(designationIds.filter(Boolean))];
  if (!unique.length) return new Set<string>();
  const result = await db().from("designations").select("id,requires_hr_precheck_and_finalizes")
    .eq("company_id", companyId).in("id", unique).eq("requires_hr_precheck_and_finalizes", true);
  if (result.error) {
    if (/does not exist|schema cache/i.test(result.error.message)) return new Set<string>();
    throw new Error(result.error.message);
  }
  return new Set((result.data ?? []).map((item) => item.id as string));
}

// Which workflow(s) the "requires HR precheck and finalizes" designation flag applies to
// is admin-configurable from the Approval Workflow Master (hr_approval_workflow_catalog.
// applies_hr_precheck_finalize_flag), not hardcoded to a specific workflow name in code.
async function workflowAppliesHrPrecheckFinalizeFlag(companyId: string, workflowCode: string) {
  const result = await db().rpc("hr_workflow_applies_hr_precheck_finalize_flag", {
    p_company_id: companyId,
    p_workflow_code: workflowCode
  }, { get: true }); // STABLE master-data read; POST is correctly blocked in user preview.
  if (result.error) {
    if (/does not exist|schema cache/i.test(result.error.message)) return false;
    throw new Error(result.error.message);
  }
  return Boolean(result.data);
}

function chainCandidates(
  chain: Candidate[],
  searchScope: SearchScope,
  designationId: string,
  lastChainIndex: number,
  designationById: Map<string, { name: string; code: string | null }>
) {
  const after = chain.filter((item) => item.chainIndex > lastChainIndex);
  if (searchScope === "immediate_reporting_manager") {
    return after.filter((item) => item.chainIndex === 0);
  }
  if (searchScope === "manager_above_team_lead") {
    const nonTeamLeads = after.filter((item) => {
      const label = item.designationId ? designationById.get(item.designationId) : null;
      return !isTeamLeadDesignation(label);
    });
    const preferred = nonTeamLeads.filter((item) => item.designationId === designationId);
    if (!preferred.length) return [];
    const targetIndex = preferred[0].chainIndex;
    return nonTeamLeads.filter((item) => item.chainIndex <= targetIndex);
  }
  if (searchScope === "reporting_chain") {
    const matchAt = after.findIndex((item) => item.designationId === designationId);
    if (matchAt >= 0) return after.slice(0, matchAt + 1);
    return [];
  }
  return [];
}

async function reportingChain(companyId: string, subjectAssignmentId: string, asOf: string): Promise<Candidate[]> {
  const chain: Candidate[] = [];
  const seenAssignments = new Set([subjectAssignmentId]);
  let current = subjectAssignmentId;
  for (let index = 0; index < 16; index += 1) {
    const relationship = await db().from("hr_reporting_relationships").select("manager_assignment_id")
      .eq("company_id", companyId).eq("subject_assignment_id", current).eq("relationship_type", "solid_line").eq("is_primary", true)
      .lte("effective_from", asOf).or(`effective_to.is.null,effective_to.gte.${asOf}`).order("effective_from", { ascending: false }).limit(1).maybeSingle();
    if (relationship.error) throw new Error(relationship.error.message);
    if (!relationship.data || seenAssignments.has(relationship.data.manager_assignment_id)) break;
    seenAssignments.add(relationship.data.manager_assignment_id);
    const assignment = await db().from("hr_work_assignments").select("id,engagement_id,designation_id,location_id,position_title,effective_from,effective_to")
      .eq("company_id", companyId).eq("id", relationship.data.manager_assignment_id).maybeSingle();
    if (assignment.error) throw new Error(assignment.error.message);
    if (!assignment.data) break;
    current = assignment.data.id;
    const candidate = await candidateFromAssignment(companyId, assignment.data, index);
    if (candidate) chain.push(candidate);
  }
  return chain;
}

async function candidateIsUnavailable(companyId: string, candidate: Candidate) {
  const person = await db().from("hr_people").select("display_name,status").eq("company_id", companyId).eq("id", candidate.personId).maybeSingle();
  if (person.error) throw new Error(person.error.message);
  if (!person.data || person.data.status !== "active") {
    return { unavailable: true, reason: "inactive person record", person: person.data, approverUserId: null as string | null };
  }
  const approverUserId = await resolveConnectApproverUserId(companyId, candidate.personId);
  if (!approverUserId) {
    return { unavailable: true, reason: "no DropX One manager login", person: person.data, approverUserId: null as string | null };
  }
  // Leave and out-of-station travel stay with this manager. A higher manager
  // on the same reporting line may approve and skip the steps below them.
  return {
    unavailable: false,
    reason: null,
    person: person.data,
    approverUserId
  };
}

async function activePersonCandidate(companyId: string, personId: string, asOf: string, chainIndex = -1): Promise<Candidate | null> {
  const engagement = await db().from("hr_engagements").select("id,person_id,worker_type,employee_id,contractor_id,status")
    .eq("company_id", companyId).eq("person_id", personId).eq("status", "active").order("start_date", { ascending: false }).limit(1).maybeSingle();
  if (engagement.error) throw new Error(engagement.error.message);
  if (!engagement.data) return null;
  const assignment = await db().from("hr_work_assignments").select("id,engagement_id,designation_id,location_id,position_title,effective_from,effective_to")
    .eq("company_id", companyId).eq("engagement_id", engagement.data.id).eq("is_primary", true)
    .lte("effective_from", asOf).or(`effective_to.is.null,effective_to.gte.${asOf}`).order("effective_from", { ascending: false }).limit(1).maybeSingle();
  if (assignment.error) throw new Error(assignment.error.message);
  return assignment.data ? candidateFromAssignment(companyId, assignment.data, chainIndex) : null;
}

async function delegatedCandidate(companyId: string, workflowCode: string, original: Candidate, asOf: string) {
  const result = await db().from("hr_approval_delegations").select("delegate_person_id,workflow_code,effective_from")
    .eq("company_id", companyId).eq("approver_person_id", original.personId).eq("is_active", true)
    .lte("effective_from", asOf).gte("effective_to", asOf);
  if (result.error) {
    if (/does not exist|schema cache/i.test(result.error.message)) return null;
    throw new Error(result.error.message);
  }
  const delegation = (result.data ?? []).filter((item) => !item.workflow_code || item.workflow_code === workflowCode)
    .sort((left, right) => Number(Boolean(right.workflow_code)) - Number(Boolean(left.workflow_code)) || right.effective_from.localeCompare(left.effective_from))[0];
  if (!delegation) return null;
  return activePersonCandidate(companyId, delegation.delegate_person_id, asOf, original.chainIndex);
}

async function scopedDesignationCandidates(companyId: string, designationId: string, scope: SearchScope, requesterLocationId: string | null, asOf: string) {
  const result = await db().from("hr_work_assignments").select("id,engagement_id,designation_id,location_id,position_title,effective_from,effective_to")
    .eq("company_id", companyId).eq("designation_id", designationId).eq("is_primary", true)
    .lte("effective_from", asOf).or(`effective_to.is.null,effective_to.gte.${asOf}`).limit(500);
  if (result.error) throw new Error(result.error.message);
  let allowedLocations: Set<string> | null = null;
  if (scope !== "reporting_chain" && scope !== "immediate_reporting_manager" && scope !== "manager_above_team_lead") {
    if (!requesterLocationId) return [];
    if (scope === "same_location") allowedLocations = new Set([requesterLocationId]);
    else {
      const requesterStation = await db().from("stations").select("region,cluster,cluster_name").eq("company_id", companyId).eq("id", requesterLocationId).maybeSingle();
      if (requesterStation.error || !requesterStation.data) return [];
      const stationResult = await db().from("stations").select("id,region,cluster,cluster_name").eq("company_id", companyId).eq("is_active", true)
        .or("hide_from_location_list.is.null,hide_from_location_list.eq.false");
      if (stationResult.error) throw new Error(stationResult.error.message);
      const cluster = requesterStation.data.cluster || requesterStation.data.cluster_name;
      allowedLocations = new Set((stationResult.data ?? []).filter((station) => scope === "same_region"
        ? Boolean(requesterStation.data?.region && station.region === requesterStation.data.region)
        : Boolean(cluster && (station.cluster || station.cluster_name) === cluster)).map((station) => station.id));
    }
  }
  const assignments = (result.data ?? []).filter((assignment) => !allowedLocations || Boolean(assignment.location_id && allowedLocations.has(assignment.location_id)));
  const candidates = await Promise.all(assignments.map((assignment) => candidateFromAssignment(companyId, assignment, -1)));
  return candidates.filter((item): item is Candidate => Boolean(item));
}

const HR_HEAD_FINAL_WORKFLOWS = new Set(["attendance_regularization", "work_from_home", "business_trip", "leave_request", "location_trace"]);

async function companyHrHeadCandidates(companyId: string, asOf: string) {
  const designations = await db().from("designations").select("id,code,name").eq("company_id", companyId);
  if (designations.error) throw new Error(designations.error.message);
  const ids = (designations.data ?? []).filter((row) => isHrHeadDesignation({ name: row.name, code: row.code })).map((row) => row.id);
  const batches = await Promise.all(ids.map((id) => scopedDesignationCandidates(companyId, id, "reporting_chain", null, asOf)));
  const seen = new Set<string>();
  return batches.flat().filter((candidate) => {
    if (seen.has(candidate.personId)) return false;
    seen.add(candidate.personId);
    return true;
  });
}

async function stepForCandidate(companyId: string, routeId: string, level: number, candidate: Candidate, via: ConfiguredApprovalStep["resolved_via"], originalPersonId: string | null, fallbackReason: string | null) {
  const state = await candidateIsUnavailable(companyId, candidate);
  if (state.unavailable || !state.approverUserId || !state.person) return null;
  return {
    step_name: `${candidate.positionTitle || `Level ${level}`} approval`, approver_user_id: state.approverUserId,
    approver_person_id: candidate.personId, approver_name: state.person.display_name,
    route_id: routeId, resolved_via: via, original_approver_person_id: originalPersonId, fallback_reason: fallbackReason
  } satisfies ConfiguredApprovalStep;
}

async function findAvailable(candidates: Candidate[], companyId: string, routeId: string, level: number, excludedPeople: Set<string>, via: ConfiguredApprovalStep["resolved_via"], originalPersonId: string | null, fallbackReason: string | null) {
  for (const candidate of candidates) {
    if (excludedPeople.has(candidate.personId)) continue;
    const step = await stepForCandidate(companyId, routeId, level, candidate, via, originalPersonId, fallbackReason);
    if (step) return { candidate, step };
  }
  return null;
}

export async function resolveConfiguredApprovalWorkflow(input: {
  companyId: string; workflowCode: string; workerType: "employee" | "contractor"; workerId: string; asOf?: string;
  maxLevel?: 1 | 2 | 3;
  /** Skip peer same_location/cluster/region scopes and use the reporting chain only. */
  reportingChainOnly?: boolean;
  /** Limit reporting-chain enforcement to these configured levels. Level 3 may then resolve a functional owner such as Finance. */
  reportingChainMaxLevel?: 1 | 2 | 3;
  /** Override the generic level-3 label when the configured final owner is not HR. */
  level3StepName?: string;
  /** When true, missing manager levels are skipped instead of throwing (caller may send to HR). */
  allowMissingApprovers?: boolean;
}): Promise<{ routeName: string; steps: ConfiguredApprovalStep[]; routeId: string; managerPolicy?: "ssa_station_manager" } | null> {
  const asOf = input.asOf ?? indiaToday();
  const worker = await activeWorkerAssignment(input.companyId, input.workerType, input.workerId, asOf);
  const keepDarkStoreApprover = await requesterIsDarkStore(input.companyId, worker.assignment.location_id);
  const route = await matchingRoute(input.companyId, input.workflowCode, worker.assignment.designation_id, worker.engagement.person_id, worker.assignment.location_id);
  if (!route) return null;
  const maxLevel = input.maxLevel ?? 3;
  const ssaManager = await resolveSsaApprovalManager({ ...input, asOf });
  const chain = await reportingChain(input.companyId, ssaManager?.assignmentId ?? worker.assignment.id, asOf);
  const designationById = await designationLabels(input.companyId, [...chain.map((item) => item.designationId ?? ""), route.level_2_designation_id ?? ""].filter(Boolean));
  // Which workflow(s) the "requires HR precheck and finalizes" reorder applies to is
  // admin-configurable from the Approval Workflow Master (per-workflow, not hardcoded
  // to any specific workflow name) — see hr_workflow_applies_hr_precheck_finalize_flag.
  // Connect will honour this for any workflow it calls this resolver with, present or
  // future, without needing a code change here.
  const precheckFinalizeDesignationIds = (await workflowAppliesHrPrecheckFinalizeFlag(input.companyId, input.workflowCode))
    ? await hrPrecheckFinalizeDesignations(input.companyId, [
      route.level_1_designation_id,
      route.level_2_designation_id ?? ""
    ].filter(Boolean))
    : new Set<string>();
  const excludedPeople = new Set<string>([worker.engagement.person_id]);
  const steps: ConfiguredApprovalStep[] = [];
  let lastChainIndex = -1;
  const peerScopes = new Set<SearchScope>(["same_location", "same_cluster", "same_region"]);
  // Set once a level-1/level-2 approver flagged "requires_hr_precheck_and_finalizes" resolves
  // (attendance regularization only — see precheckFinalizeDesignationIds above). Its own step
  // is held back until the very end (after an HR review step is spliced in front of it), and
  // the route's normal level-3/HR-final resolution is skipped entirely — this designation's
  // step replaces it as the request's true final approval.
  let deferredFinalStep: ConfiguredApprovalStep | null = null;
  for (const level of [1, 2, 3] as const) {
    if (level > maxLevel) continue;
    if (level === 1 && ssaManager) {
      steps.push({
        step_name: ssaManager.stepName, approver_user_id: ssaManager.userId,
        approver_person_id: ssaManager.personId, approver_name: ssaManager.name,
        route_id: route.id, resolved_via: ssaManager.isFallback ? "fallback" : "configured_designation",
        original_approver_person_id: null, fallback_reason: ssaManager.fallbackReason
      });
      excludedPeople.add(ssaManager.personId);
      continue;
    }

    if (level === 2 && !route.level_2_required) continue;
    // Older SSA routes placed TL at L1 and CM at L2. CM now owns L1;
    // do not turn the duplicate CM seat into an extra fallback approval.
    // Code CM is City Manager in People — Cluster Manager is CLM only.
    if (level === 2 && ssaManager && ["CLM", "TL", "ATL"].includes(
      String(designationById.get(route.level_2_designation_id ?? "")?.code ?? "").toUpperCase()
    )) continue;
    if (level === 3 && (deferredFinalStep || !route.hr_final_required)) continue;
    if (level === 3 && HR_HEAD_FINAL_WORKFLOWS.has(input.workflowCode)) {
      const hrCandidates = await companyHrHeadCandidates(input.companyId, asOf);
      const hrResolved = await findAvailable(hrCandidates, input.companyId, route.id, 3, excludedPeople, "configured_designation", null, null);
      if (!hrResolved) {
        if (input.allowMissingApprovers) continue;
        throw new Error("Workforce final approval is not available. Only the Workforce Head can take this step. Contact the Workforce team.");
      }
      hrResolved.step.step_name = input.level3StepName ?? "Workforce final approval";
      excludedPeople.add(hrResolved.candidate.personId);
      steps.push(hrResolved.step);
      continue;
    }
    const designationId = level === 1 ? route.level_1_designation_id : level === 2 ? route.level_2_designation_id : route.hr_final_designation_id;
    if (!designationId) {
      if (input.allowMissingApprovers) continue;
      throw new Error(`${level === 3 ? "Workforce final" : `Level ${level}`} approver designation is missing. Contact the Workforce team.`);
    }
    const configuredScope = level === 1 ? route.level_1_search_scope : level === 2 ? route.level_2_search_scope : route.hr_final_search_scope;
    const fallbackMode = level === 1 ? route.level_1_fallback_mode : level === 2 ? route.level_2_fallback_mode : route.hr_final_fallback_mode;
    const fallbackPersonId = level === 1 ? route.level_1_fallback_person_id : level === 2 ? route.level_2_fallback_person_id : route.hr_final_fallback_person_id;
    const reportingChainMaxLevel = input.reportingChainMaxLevel ?? 3;
    const forceChain = Boolean(input.reportingChainOnly)
      && level <= reportingChainMaxLevel
      && (peerScopes.has(configuredScope) || level <= 2);
    const searchScope: SearchScope = forceChain
      ? (level === 1 ? "immediate_reporting_manager" : "reporting_chain")
      : configuredScope;
    const primaryCandidates = forceChain
      ? (level === 1
        ? chainCandidates(chain, "immediate_reporting_manager", designationId, lastChainIndex, designationById)
        : chain.filter((item) => item.chainIndex > lastChainIndex))
      : ["reporting_chain", "immediate_reporting_manager", "manager_above_team_lead"].includes(searchScope)
        ? chainCandidates(chain, searchScope, designationId, lastChainIndex, designationById)
        : await scopedDesignationCandidates(input.companyId, designationId, searchScope, worker.assignment.location_id, asOf);
    if (!forceChain && (searchScope === "reporting_chain" || searchScope === "manager_above_team_lead") && primaryCandidates.length > 1) {
      let added = false;
      for (const candidate of primaryCandidates) {
        if (excludedPeople.has(candidate.personId)) continue;
        let chosen = candidate;
        let via: ConfiguredApprovalStep["resolved_via"] = "configured_designation";
        let originalPersonId: string | null = null;
        let fallbackReason: string | null = null;
        const delegated = keepDarkStoreApprover ? null : await delegatedCandidate(input.companyId, input.workflowCode, candidate, asOf);
        if (delegated && !excludedPeople.has(delegated.personId)) {
          chosen = delegated;
          via = "delegation";
          originalPersonId = candidate.personId;
          fallbackReason = "Temporary approval cover";
        }
        const step = await stepForCandidate(input.companyId, route.id, level, chosen, via, originalPersonId, fallbackReason);
        if (!step) continue;
        excludedPeople.add(chosen.personId);
        if (chosen.chainIndex >= 0) lastChainIndex = Math.max(lastChainIndex, chosen.chainIndex);
        steps.push(step);
        added = true;
      }
      if (added) continue;
    }
    let resolved = await findAvailable(primaryCandidates, input.companyId, route.id, level, excludedPeople, "configured_designation", null, null);
    const original = primaryCandidates.find((item) => !excludedPeople.has(item.personId)) ?? null;
    if (original) {
      const delegated = keepDarkStoreApprover ? null : await delegatedCandidate(input.companyId, input.workflowCode, original, asOf);
      if (delegated && !excludedPeople.has(delegated.personId)) {
        const delegationStep = await stepForCandidate(input.companyId, route.id, level, delegated, "delegation", original.personId, "Temporary approval cover");
        if (delegationStep) resolved = { candidate: delegated, step: delegationStep };
      }
    }
    if (!resolved && fallbackMode !== "block") {
      let fallbackCandidates: Candidate[] = [];
      if (forceChain || fallbackMode === "target_reporting_manager" || fallbackMode === "next_reporting_manager") {
        const after = original?.chainIndex ?? lastChainIndex;
        fallbackCandidates = chain.filter((item) => item.chainIndex > after);
      } else if (fallbackMode === "specific_person" && fallbackPersonId) {
        const candidate = await activePersonCandidate(input.companyId, fallbackPersonId, asOf);
        if (candidate) fallbackCandidates = [candidate];
      } else {
        const fallbackScope = fallbackMode.replace("same_designation_", "same_") as SearchScope;
        fallbackCandidates = await scopedDesignationCandidates(input.companyId, designationId, fallbackScope, worker.assignment.location_id, asOf);
      }
      resolved = await findAvailable(fallbackCandidates, input.companyId, route.id, level, excludedPeople, "fallback", original?.personId ?? null, original ? "Configured approver unavailable" : "Configured designation not found");
    }
    if (!resolved) {
      if (input.allowMissingApprovers) continue;
      throw new Error(`${level === 3 ? "Workforce final" : `Level ${level}`} approval is not available for this request. Contact the Workforce team.`);
    }
    if (level === 3) resolved.step.step_name = input.level3StepName ?? "Workforce final approval";
    else if (forceChain && level === 1) resolved.step.step_name = "Reporting manager approval";
    else if (forceChain) resolved.step.step_name = "Next reporting manager approval";
    excludedPeople.add(resolved.candidate.personId);
    if (resolved.candidate.chainIndex >= 0) lastChainIndex = Math.max(lastChainIndex, resolved.candidate.chainIndex);
    if (level !== 3 && !deferredFinalStep && !forceChain && precheckFinalizeDesignationIds.has(designationId)) {
      // This approver requires an HR review immediately before them, and becomes the
      // request's final step. Resolve the HR step now (reusing the route's hr_final_*
      // config as the source of who counts as "HR" for this route), splice it in ahead
      // of the deferred final step, and hold this step back until after the loop.
      if (!route.hr_final_designation_id) {
        if (!input.allowMissingApprovers) throw new Error("Workforce final approver designation is missing. Contact the Workforce team.");
        steps.push(resolved.step);
        continue;
      }
      const hrHeadFinal = HR_HEAD_FINAL_WORKFLOWS.has(input.workflowCode);
      const hrCandidates = hrHeadFinal
        ? await companyHrHeadCandidates(input.companyId, asOf)
        : ["reporting_chain", "immediate_reporting_manager", "manager_above_team_lead"].includes(route.hr_final_search_scope)
        ? chainCandidates(chain, route.hr_final_search_scope, route.hr_final_designation_id, lastChainIndex, designationById)
        : await scopedDesignationCandidates(input.companyId, route.hr_final_designation_id, route.hr_final_search_scope, worker.assignment.location_id, asOf);
      let hrResolved = await findAvailable(hrCandidates, input.companyId, route.id, 3, excludedPeople, "configured_designation", null, null);
      if (!hrResolved && !hrHeadFinal && route.hr_final_fallback_mode !== "block") {
        let hrFallbackCandidates: Candidate[] = [];
        if (route.hr_final_fallback_mode === "specific_person" && route.hr_final_fallback_person_id) {
          const candidate = await activePersonCandidate(input.companyId, route.hr_final_fallback_person_id, asOf);
          if (candidate) hrFallbackCandidates = [candidate];
        } else if (route.hr_final_fallback_mode === "target_reporting_manager" || route.hr_final_fallback_mode === "next_reporting_manager") {
          hrFallbackCandidates = chain.filter((item) => item.chainIndex > lastChainIndex);
        } else {
          const fallbackScope = route.hr_final_fallback_mode.replace("same_designation_", "same_") as SearchScope;
          hrFallbackCandidates = await scopedDesignationCandidates(input.companyId, route.hr_final_designation_id, fallbackScope, worker.assignment.location_id, asOf);
        }
        hrResolved = await findAvailable(hrFallbackCandidates, input.companyId, route.id, 3, excludedPeople, "fallback", null, "Configured designation not found");
      }
      if (!hrResolved) {
        if (!input.allowMissingApprovers) throw new Error("Workforce review approval is not available for this request. Contact the Workforce team.");
        steps.push(resolved.step);
        continue;
      }
      hrResolved.step.step_name = "Workforce review";
      excludedPeople.add(hrResolved.candidate.personId);
      if (hrResolved.candidate.chainIndex >= 0) lastChainIndex = Math.max(lastChainIndex, hrResolved.candidate.chainIndex);
      steps.push(hrResolved.step);
      deferredFinalStep = resolved.step;
      continue;
    }
    steps.push(resolved.step);
  }
  if (deferredFinalStep) steps.push(deferredFinalStep);
  return { routeName: route.route_name, steps, routeId: route.id, ...(ssaManager ? { managerPolicy: "ssa_station_manager" as const } : {}) };
}
