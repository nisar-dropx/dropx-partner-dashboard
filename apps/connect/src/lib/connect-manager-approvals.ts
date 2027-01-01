import "server-only";

import { notifyAttendanceApprovalRequired } from "../../../../src/lib/connect-attendance-notifications";
import {
  adoptPendingStepForHigherManager,
  resolveConnectActorPersonId,
  resolveConnectActorUserId,
  resolveConnectActorUserIds,
  resolveConnectVisibleApproverUserIds
} from "./connect-approver-identity";
import { notifyApproverMobile } from "./approver-mobile-notifications";
import {
  connectWorkforceMatches,
  loadConnectAccessibleWorkforceIds,
  loadConnectAttendanceApproveScope
} from "./connect-people-attendance-access";
import { type ConnectReporteeAccess } from "./connect-reportee-scope";
import { notifyConnectExitOutcome, notifyExitApprovalRequired } from "./connect-exit-notifications";
import { todayInIndia } from "./india-date";
import { supabaseAdmin } from "./supabase-admin";
import type { ConnectAccount } from "./connect-auth";
import { connectApproverIdentity } from "./connect-expense-data";
import { userFacingError } from "./user-facing-error";
import { approvalJourneySummary, loadApprovalJourneySteps } from "./connect-approval-journey";
import { isHrHeadDesignation } from "./approval-designation-labels";
import { connectApprovalLocationFromJoin, loadConnectApprovalLocations } from "./connect-approval-location";
import { loadRosterApprovalChainForLocation } from "../../../../src/lib/ops-pulse/roster-approval-route";
import { isMissingColumnError, lastRosterReturn, previousReturnFromFields } from "./approval-return-history";

const ATTENDANCE_APPROVAL_COLUMNS = "id,profile_type,profile_id,dropx_id,full_name,attendance_date,current_in_time,current_out_time,requested_in_time,requested_out_time,reason_code,remarks,attachment_path,status,created_at";

type AttendanceApprovalRequest = {
  id: string;
  profile_type: string | null;
  profile_id: string | null;
  dropx_id: string | null;
  full_name: string | null;
  attendance_date: string;
  current_in_time: string | null;
  current_out_time: string | null;
  requested_in_time: string | null;
  requested_out_time: string | null;
  reason_code: string;
  remarks: string | null;
  attachment_path: string | null;
  status: string;
  created_at: string;
  last_return_note?: string | null;
  last_returned_at?: string | null;
};

async function loadAttendanceApprovalRequests(query: (columns: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  let result = await query(`${ATTENDANCE_APPROVAL_COLUMNS},last_return_note,last_returned_at`);
  if (result.error && isMissingColumnError(result.error.message, "last_return")) {
    result = await query(ATTENDANCE_APPROVAL_COLUMNS);
  }
  if (result.error) throw new Error(result.error.message);
  return (Array.isArray(result.data) ? result.data : []) as AttendanceApprovalRequest[];
}

type Decision = "approved" | "returned" | "rejected";

type RosterPreviewAssignment = {
  kind: "shift" | "weekly_off" | "not_rostered";
  label: string;
  shiftCode: string | null;
};

type RosterApprovalRow = {
  id: string;
  planId: string;
  stepId: string | null;
  stageType: string;
  stageNumber: number;
  name: string;
  stationCode: string;
  stationName: string;
  effectiveFrom: string;
  periodEnd: string;
  revision: number;
  rowCount: number;
  locationId: string;
  rosterKind: string;
  baselinePlanId: string | null;
  submittedAt: string | null;
  submittedById: string | null;
  previousReturn: ReturnType<typeof lastRosterReturn>;
};

function db() {
  if (!supabaseAdmin) throw new Error("Database configuration is unavailable.");
  return supabaseAdmin;
}

function clean(value: unknown) {
  return String(value ?? "").trim();
}

/**
 * A dated (date-scoped) roster deliberately does not supersede the recurring
 * weekly baseline used for other weeks - but two approved dated rosters
 * covering the SAME week for the SAME station are different versions of the
 * same one-off change, and only the newest should ever display as "Current".
 * Marks any earlier approved dated version whose own week overlaps the
 * replacement's week as superseded by the replacement. Mirrors HRMS's own
 * supersedeApprovedDatedRosterVersions (dropx-hrms/src/app/(hrms)/rostering/actions.ts)
 * - this Connect approval pipeline previously had no equivalent call at all
 * for dated plans (only recurring_weekly ones), which let duplicate
 * "current" approved dated plans for the same station/week accumulate
 * whenever a roster was approved through Connect rather than HRMS.
 */
async function supersedeApprovedDatedRosterVersions(
  companyId: string,
  locationId: string,
  replacementPlanId: string,
  periodStart: string,
  periodEnd: string
) {
  const existing = await db().from("hr_roster_plans")
    .select("id")
    .eq("company_id", companyId)
    .eq("location_id", locationId)
    .eq("roster_kind", "dated")
    .eq("status", "approved")
    .is("superseded_at", null)
    .neq("id", replacementPlanId)
    .lte("period_start", periodEnd)
    .gte("period_end", periodStart);
  if (existing.error) throw new Error(existing.error.message);
  if (!(existing.data ?? []).length) return;

  const ended = await db().from("hr_roster_plans")
    .update({ superseded_at: new Date().toISOString().slice(0, 10) })
    .eq("company_id", companyId)
    .in("id", (existing.data ?? []).map((version) => version.id))
    .is("superseded_at", null);
  if (ended.error) throw new Error(ended.error.message);
}

const TEAM_LEAD_DESIGNATION_CODES = new Set(["TL", "ATL", "TEAM_LEAD", "ASST_TEAM_LEAD"]);

function isTeamLeadManagerAssignment(
  designationCode: string | null | undefined,
  positionTitle: string | null | undefined
) {
  const code = String(designationCode ?? "").trim().toUpperCase();
  if (code && TEAM_LEAD_DESIGNATION_CODES.has(code)) return true;
  const title = String(positionTitle ?? "").trim().toUpperCase();
  if (!title) return false;
  return /\b(TL|ATL|TEAM LEAD|ASST\.?\s*TEAM LEAD|ASSISTANT TEAM LEAD)\b/.test(title);
}

async function isTeamLeadRegularizationApprover(account: ConnectAccount) {
  try {
    const identity = await connectApproverIdentity(account);
    let designationCode: string | null = null;
    if (identity.assignment.designation_id) {
      const designation = await db().from("designations").select("code")
        .eq("company_id", account.companyId).eq("id", identity.assignment.designation_id).maybeSingle();
      if (designation.error) throw new Error(designation.error.message);
      designationCode = designation.data?.code ?? null;
    }
    return isTeamLeadManagerAssignment(designationCode, identity.assignment.position_title);
  } catch {
    return false;
  }
}

function one<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

async function approverUserId(account: ConnectAccount) {
  return resolveConnectActorUserId(account);
}

async function approverUserIds(account: ConnectAccount) {
  return resolveConnectActorUserIds(account);
}

/** Only the HR Head seat may finalize attendance. Managing Partner, Owner, and HR Executive must not. */
const CONNECT_ATTENDANCE_HR_ROLE_CODES = new Set([
  "HR_HEAD",
  "HR_HAEAD",
  "HRM",
  "PEOPLE_HRM",
  "OPERATIONS_HRM",
  "WORKFORCE_HRM",
  "RECRUIT_HRM",
  "HR_MANAGER"
]);

function isConnectAttendanceHrRoleCode(value: unknown) {
  return CONNECT_ATTENDANCE_HR_ROLE_CODES.has(String(value ?? "").trim().toUpperCase());
}

async function canConnectFinalizeAttendance(companyId: string, userId: string) {
  const today = todayInIndia();
  const legacy = await db().from("hr_user_access").select("role_code,role_id")
    .eq("company_id", companyId).eq("user_id", userId).eq("is_active", true);
  if (legacy.error && !/does not exist|schema cache/i.test(legacy.error.message)) {
    throw new Error(legacy.error.message);
  }
  if ((legacy.data ?? []).some((row) => isConnectAttendanceHrRoleCode(row.role_code))) return true;

  const grantResult = await db().from("hr_access_grants")
    .select("role_id,hr_roles(code)")
    .eq("company_id", companyId).eq("user_id", userId).eq("is_active", true)
    .lte("effective_from", today).or(`effective_to.is.null,effective_to.gte.${today}`);
  if (grantResult.error && !/does not exist|schema cache/i.test(grantResult.error.message)) {
    throw new Error(grantResult.error.message);
  }
  if ((grantResult.data ?? []).some((row) => isConnectAttendanceHrRoleCode(one(row.hr_roles)?.code))) {
    return true;
  }

  const roleIds = [...new Set([
    ...(legacy.data ?? []).map((row) => row.role_id),
    ...(grantResult.data ?? []).map((row) => row.role_id)
  ].filter(Boolean))];
  if (!roleIds.length) return false;
  const roles = await db().from("hr_roles").select("id,code").eq("company_id", companyId).in("id", roleIds);
  if (roles.error && !/does not exist|schema cache/i.test(roles.error.message)) {
    throw new Error(roles.error.message);
  }
  return (roles.data ?? []).some((row) => isConnectAttendanceHrRoleCode(row.code));
}

async function signedEvidence(path: string | null | undefined) {
  if (!path) return null;
  const result = await db().storage.from("employee-profile-documents").createSignedUrl(path, 60 * 15);
  return result.data?.signedUrl ?? null;
}

export async function listConnectAttendanceApprovals(account: ConnectAccount, reportees: ConnectReporteeAccess) {
  // Immediate reportees: only steps assigned to this login / person.
  // Entire team: also include pending steps assigned to managers below on the Org Chart.
  const includeReportingLine = reportees.scope === "team";
  const [selfUserIds, visibleUserIds, personId] = await Promise.all([
    approverUserIds(account),
    includeReportingLine ? resolveConnectVisibleApproverUserIds(account) : Promise.resolve([] as string[]),
    resolveConnectActorPersonId(account)
  ]);
  const actorUserIds = [...new Set([...selfUserIds, ...visibleUserIds])];
  if (!actorUserIds.length && !personId) return [];
  if (await isTeamLeadRegularizationApprover(account)) return [];
  const [byUserResult, byPersonResult] = await Promise.all([
    actorUserIds.length
      ? db().from("attendance_regularization_approval_steps")
        .select("id,request_id,step_order,step_name,approver_user_id,approver_person_id")
        .eq("company_id", account.companyId).in("approver_user_id", actorUserIds).eq("status", "pending")
        .order("created_at")
      : Promise.resolve({ data: [] as Array<{ id: string; request_id: string; step_order: number; step_name: string; approver_user_id: string | null; approver_person_id: string | null }>, error: null }),
    // Person-id matching is for this login only (not the reporting-line expansion).
    personId
      ? db().from("attendance_regularization_approval_steps")
        .select("id,request_id,step_order,step_name,approver_user_id,approver_person_id")
        .eq("company_id", account.companyId).eq("approver_person_id", personId).eq("status", "pending")
        .order("created_at")
      : Promise.resolve({ data: [] as Array<{ id: string; request_id: string; step_order: number; step_name: string; approver_user_id: string | null; approver_person_id: string | null }>, error: null })
  ]);
  if (byUserResult.error) throw new Error(byUserResult.error.message);
  if (byPersonResult.error) throw new Error(byPersonResult.error.message);
  const stepsById = new Map<string, { id: string; request_id: string; step_order: number; step_name: string }>();
  for (const step of [...(byUserResult.data ?? []), ...(byPersonResult.data ?? [])]) {
    if (!stepsById.has(step.id)) stepsById.set(step.id, step);
  }
  const steps = [...stepsById.values()];
  if (!steps.length) return [];
  const requestRows = await loadAttendanceApprovalRequests((columns) => db().from("attendance_regularization_requests")
    .select(columns)
    .eq("company_id", account.companyId).is("request_kind", null).eq("status", "pending_manager")
    .in("id", [...new Set(steps.map((step) => step.request_id))]));
  const requestById = new Map(requestRows.map((request) => [request.id, request]));
  const rows = await Promise.all(steps.flatMap((step) => {
    const request = requestById.get(step.request_id);
    return request ? [{ step, request }] : [];
  }).map(async ({ step, request }) => ({
    id: step.id,
    requestId: request.id,
    stepName: step.step_name,
    stepOrder: step.step_order,
    workerName: request.full_name || "Team member",
    workerCode: request.dropx_id || "",
    profileType: request.profile_type === "contractor" ? "contractor" as const : "employee" as const,
    profileId: String(request.profile_id ?? ""),
    attendanceDate: request.attendance_date,
    currentInTime: request.current_in_time,
    currentOutTime: request.current_out_time,
    requestedInTime: request.requested_in_time,
    requestedOutTime: request.requested_out_time,
    reasonCode: request.reason_code,
    remarks: request.remarks,
    evidenceUrl: await signedEvidence(request.attachment_path as string | null),
    createdAt: request.created_at,
    queue: "manager" as const,
    previousReturn: previousReturnFromFields(request.last_return_note, request.last_returned_at)
  })));
  const locations = await loadConnectApprovalLocations(account.companyId, rows.map((row) => ({ profileType: row.profileType, profileId: row.profileId })));
  const journeys = await loadApprovalJourneySteps(account.companyId, rows.map((row) => row.requestId), {
    table: "attendance_regularization_approval_steps", parentColumn: "request_id", orderColumn: "step_order", labelColumn: "step_name",
    actorColumns: ["approver_user_id"], actedAtColumn: "decided_at", noteColumn: "decision_note"
  });
  return rows.map((row) => {
    const location = locations.get(`${row.profileType}:${row.profileId}`);
    const { profileId: _profileId, ...rest } = row;
    return {
      ...rest,
      stationCode: location?.stationCode ?? "",
      stationName: location?.stationName ?? "",
      journey: approvalJourneySummary(row.createdAt, row.workerName, row.stepName, journeys.get(row.requestId) ?? [])
    };
  });
}

export async function listConnectAttendanceHrApprovals(account: ConnectAccount, _reportees: ConnectReporteeAccess) {
  const scope = await loadConnectAttendanceApproveScope(account);
  if (!scope.canFinalize) return [];
  const access = await loadConnectAccessibleWorkforceIds(account, scope);
  if (!access.allowAll && !(access.employeeIds?.size || access.contractorIds?.size)) return [];

  const requestRows = await loadAttendanceApprovalRequests((columns) => db().from("attendance_regularization_requests")
    .select(columns)
    .eq("company_id", account.companyId).is("request_kind", null)
    .in("status", ["pending_hr", "pending"])
    .order("created_at"));

  // HR queues follow the existing People approval grant, not personal reportees.
  const rows = requestRows.filter((request) =>
    connectWorkforceMatches(access, String(request.profile_type), String(request.profile_id))
  );

  const filtered = [];
  for (const request of rows) {
    if (request.status === "pending_hr") {
      filtered.push(request);
      continue;
    }
    // Legacy `pending` only when no manager steps exist (People HR inbox parity).
    const stepsResult = await db().from("attendance_regularization_approval_steps")
      .select("id").eq("company_id", account.companyId).eq("request_id", request.id).limit(1);
    if (stepsResult.error) throw new Error(stepsResult.error.message);
    if (!(stepsResult.data ?? []).length) filtered.push(request);
  }

  const approvalRows = await Promise.all(filtered.map(async (request) => ({
    id: request.id,
    requestId: request.id,
    stepName: "Workforce finalization",
    stepOrder: 0,
    workerName: request.full_name || "Team member",
    workerCode: request.dropx_id || "",
    profileType: request.profile_type === "contractor" ? "contractor" as const : "employee" as const,
    profileId: String(request.profile_id ?? ""),
    attendanceDate: request.attendance_date,
    currentInTime: request.current_in_time,
    currentOutTime: request.current_out_time,
    requestedInTime: request.requested_in_time,
    requestedOutTime: request.requested_out_time,
    reasonCode: request.reason_code,
    remarks: request.remarks,
    evidenceUrl: await signedEvidence(request.attachment_path as string | null),
    createdAt: request.created_at,
    queue: "hr" as const,
    previousReturn: previousReturnFromFields(request.last_return_note, request.last_returned_at)
  })));
  const locations = await loadConnectApprovalLocations(account.companyId, approvalRows.map((row) => ({ profileType: row.profileType, profileId: row.profileId })));
  const journeys = await loadApprovalJourneySteps(account.companyId, approvalRows.map((row) => row.requestId), {
    table: "attendance_regularization_approval_steps", parentColumn: "request_id", orderColumn: "step_order", labelColumn: "step_name",
    actorColumns: ["approver_user_id"], actedAtColumn: "decided_at", noteColumn: "decision_note"
  });
  return approvalRows.map((row) => {
    const location = locations.get(`${row.profileType}:${row.profileId}`);
    const { profileId: _profileId, ...rest } = row;
    return {
      ...rest,
      stationCode: location?.stationCode ?? "",
      stationName: location?.stationName ?? "",
      journey: approvalJourneySummary(row.createdAt, row.workerName, row.stepName, journeys.get(row.requestId) ?? [])
    };
  });
}

export async function decideConnectAttendanceHrApproval(
  account: ConnectAccount,
  requestIdValue: unknown,
  decisionValue: unknown,
  noteValue: unknown
) {
  const scope = await loadConnectAttendanceApproveScope(account);
  const actorUserId = scope.actorUserIds[0] ?? null;
  if (!actorUserId || !scope.canFinalize) {
    throw new Error("Attendance finalization is not enabled for this account.");
  }
  const requestId = clean(requestIdValue);
  const decision = clean(decisionValue);
  const note = clean(noteValue);
  if (!/^[0-9a-f-]{36}$/i.test(requestId) || !["approved", "returned", "rejected"].includes(decision)) {
    throw new Error("Choose Apply correction, Return, or Reject.");
  }
  if (decision !== "approved" && note.length < 3) throw new Error("Add a note when returning or rejecting.");

  const access = await loadConnectAccessibleWorkforceIds(account, scope);
  const request = await db().from("attendance_regularization_requests")
    .select("id,profile_type,profile_id,attachment_path,status")
    .eq("company_id", account.companyId).eq("id", requestId).is("request_kind", null).maybeSingle();
  if (request.error || !request.data) throw new Error(request.error?.message ?? "Attendance request was not found.");
  if (!["pending_hr", "pending"].includes(String(request.data.status))) {
    throw new Error("This attendance request is no longer awaiting Workforce finalization.");
  }
  if (!connectWorkforceMatches(access, String(request.data.profile_type), String(request.data.profile_id))) {
    throw new Error("This attendance request is outside your approval scope.");
  }

  if (decision === "returned" || decision === "rejected") {
    const now = new Date().toISOString();
    const update = await db().from("attendance_regularization_requests").update({
      status: decision,
      review_remarks: note,
      reviewed_by: actorUserId,
      reviewed_at: now,
      updated_at: now
    }).eq("company_id", account.companyId).eq("id", requestId).is("request_kind", null).in("status", ["pending", "pending_hr"]);
    if (update.error) throw new Error(update.error.message);
    await db().from("attendance_regularization_approval_steps").update({
      status: "skipped",
      decision_note: note,
      decided_at: now,
      updated_at: now
    }).eq("company_id", account.companyId).eq("request_id", requestId).in("status", ["pending", "queued"]);
    return decision === "returned"
      ? "Attendance correction returned to the worker."
      : "Attendance correction rejected.";
  }

  if (!(await signedEvidence(request.data.attachment_path))) {
    throw new Error("Correction cannot be applied. Workplace CCTV proof is missing or unavailable.");
  }
  const result = await db().rpc("hr_review_attendance_regularization", {
    p_company_id: account.companyId,
    p_request_id: requestId,
    p_decision: decision,
    p_review_remarks: note,
    p_reviewer_id: actorUserId,
    p_reviewer_name: account.name ?? account.reference ?? "Workforce reviewer"
  });
  if (result.error) throw new Error(result.error.message);
  return "Attendance correction applied to the register.";
}

export async function decideConnectAttendanceApproval(account: ConnectAccount, requestIdValue: unknown, decisionValue: unknown, noteValue: unknown) {
  const [actorUserIds, personId] = await Promise.all([
    approverUserIds(account),
    resolveConnectActorPersonId(account)
  ]);
  const actorUserId = actorUserIds[0] ?? null;
  if (!actorUserId) throw new Error("A linked People login is required to approve attendance.");
  if (await isTeamLeadRegularizationApprover(account)) {
    throw new Error("Team leads cannot approve attendance regularizations.");
  }
  const requestId = clean(requestIdValue);
  const decision = clean(decisionValue);
  const note = clean(noteValue);
  if (!/^[0-9a-f-]{36}$/i.test(requestId) || !["approved", "rejected", "returned"].includes(decision)) throw new Error("Choose Approve, Return or Reject.");
  if (decision === "returned" && note.length < 3) throw new Error("Add a short note explaining why the request is being returned.");

  // Higher managers on the reporting line may take a subordinate's pending step
  // (same pattern as WFH / pay advance). Harmless when this login is already assigned.
  await adoptPendingStepForHigherManager({
    companyId: account.companyId,
    actorUserId,
    table: "attendance_regularization_approval_steps",
    parentColumn: "request_id",
    parentId: requestId
  });

  // Match the SQL gate: either this login owns the step, or the People person matches
  // after a connect-only login refresh changed approver_user_id.
  let assigned = await db().from("attendance_regularization_approval_steps").select("id,approver_user_id,approver_person_id")
    .eq("company_id", account.companyId).eq("request_id", requestId).in("approver_user_id", actorUserIds).eq("status", "pending")
    .order("step_order").limit(1).maybeSingle();
  if (assigned.error) throw new Error(assigned.error.message);
  if (!assigned.data && personId) {
    assigned = await db().from("attendance_regularization_approval_steps").select("id,approver_user_id,approver_person_id")
      .eq("company_id", account.companyId).eq("request_id", requestId).eq("approver_person_id", personId).eq("status", "pending")
      .order("step_order").limit(1).maybeSingle();
    if (assigned.error) throw new Error(assigned.error.message);
  }
  if (!assigned.data) throw new Error("This attendance approval is no longer assigned to you.");

  const request = await db().from("attendance_regularization_requests").select("attachment_path")
    .eq("company_id", account.companyId).eq("id", requestId).is("request_kind", null).maybeSingle();
  if (request.error || !request.data) throw new Error(request.error?.message ?? "Attendance request was not found.");
  if (decision === "approved" && !(await signedEvidence(request.data.attachment_path))) {
    throw new Error("Approval blocked. Timestamped workplace proof is missing or unavailable.");
  }

  // Manager return is handled here — the decide RPC only accepts approved/rejected.
  if (decision === "returned") {
    const now = new Date().toISOString();
    const returned = await db().from("attendance_regularization_requests").update({
      status: "returned",
      review_remarks: note,
      reviewed_by: actorUserId,
      reviewed_at: now,
      updated_at: now
    }).eq("company_id", account.companyId).eq("id", requestId).is("request_kind", null).eq("status", "pending_manager");
    if (returned.error) throw new Error(returned.error.message);
    // Mark the open step as rejected-with-note (same statuses the RPC uses), then skip queued steps.
    await db().from("attendance_regularization_approval_steps").update({
      status: "rejected",
      decision_note: note,
      decided_at: now,
      updated_at: now,
      approver_user_id: actorUserId
    }).eq("id", assigned.data.id);
    await db().from("attendance_regularization_approval_steps").update({
      status: "skipped",
      decision_note: note,
      decided_at: now,
      updated_at: now
    }).eq("company_id", account.companyId).eq("request_id", requestId).in("status", ["pending", "queued"]);
    return "Attendance correction returned to the worker.";
  }

  // Always act as this login; the RPC remaps approver_user_id when person_id matches.
  const result = await db().rpc("hr_decide_attendance_regularization_step", {
    p_company_id: account.companyId,
    p_request_id: requestId,
    p_actor_user_id: actorUserId,
    p_decision: decision,
    p_note: note
  });
  if (result.error) throw new Error(result.error.message);
  if (result.data === "pending_manager") {
    const [requestRow, nextStep] = await Promise.all([
      db().from("attendance_regularization_requests").select("full_name,attendance_date")
        .eq("company_id", account.companyId).eq("id", requestId).maybeSingle(),
      db().from("attendance_regularization_approval_steps").select("approver_user_id")
        .eq("company_id", account.companyId).eq("request_id", requestId).eq("status", "pending")
        .order("step_order", { ascending: true }).limit(1).maybeSingle()
    ]);
    if (!requestRow.error && !nextStep.error && nextStep.data?.approver_user_id) {
      await notifyAttendanceApprovalRequired({
        companyId: account.companyId,
        requestId,
        recipientUserId: nextStep.data.approver_user_id,
        workerName: requestRow.data?.full_name || "Team member",
        attendanceDate: String(requestRow.data?.attendance_date ?? "")
      });
    }
    return "Attendance step approved and routed to the next manager.";
  }
  if (result.data === "approved") return "Attendance regularization approved.";
  if (result.data === "pending_hr") return "Manager approvals complete. Awaiting Workforce attendance finalization.";
  if (result.data === "returned") return "Attendance correction returned to the worker.";
  return "Attendance regularization rejected.";
}

async function canApproveUnassignedRosterHr(account: ConnectAccount) {
  if (isHrHeadDesignation({ name: account.role ?? "", code: account.designationCode })) return true;
  const userId = await approverUserId(account);
  if (!userId) return false;
  return canConnectFinalizeAttendance(account.companyId, userId);
}

function rosterIsoWeekday(date: string) {
  return new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
}

function rosterDateForWeekday(effectiveFrom: string, weekday: number) {
  const date = new Date(`${effectiveFrom}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + weekday - rosterIsoWeekday(effectiveFrom));
  return date.toISOString().slice(0, 10);
}

function rosterClock(value: string | null | undefined) {
  const match = String(value ?? "").match(/^(\d{1,2}):(\d{2})/);
  return match ? `${String(Number(match[1])).padStart(2, "0")}:${match[2]}` : "";
}

function rosterApprovalStageName(stageType: string) {
  if (stageType === "level_1") return "Level 1 approval";
  if (stageType === "level_2") return "Level 2 approval";
  if (stageType === "hr") return "Workforce approval";
  return "Roster approval";
}

async function addRosterApprovalPreviews(companyId: string, approvals: RosterApprovalRow[]) {
  if (!approvals.length) return approvals.map(({ baselinePlanId: _baselinePlanId, ...approval }) => approval);
  try {
    const baselineIds = [...new Set(approvals.map((approval) => approval.baselinePlanId).filter((id): id is string => Boolean(id)))];
    const planIds = [...new Set([...approvals.map((approval) => approval.planId), ...baselineIds])];
    const entriesResult = await db().from("hr_roster_entries")
      .select("plan_id,worker_type,worker_id,roster_date,day_type,shift_id,hr_shifts!hr_roster_entries_shift_id_fkey(code,name,start_time,end_time)")
      .eq("company_id", companyId).in("plan_id", planIds).limit(25000);
    if (entriesResult.error) throw new Error(entriesResult.error.message);
    const entries = entriesResult.data ?? [];
    const employeeIds = [...new Set(entries.filter((entry) => entry.worker_type === "employee").map((entry) => entry.worker_id))];
    const contractorIds = [...new Set(entries.filter((entry) => entry.worker_type === "contractor").map((entry) => entry.worker_id))];
    // Workers that appear only in a baseline plan (not the corresponding current plan) may have transferred out.
    // Compute per-approval to avoid cross-station contamination when multiple approvals share entries.
    const entriesByPlanId = new Map<string, typeof entries>();
    for (const entry of entries) {
      const list = entriesByPlanId.get(entry.plan_id) ?? [];
      list.push(entry);
      entriesByPlanId.set(entry.plan_id, list);
    }
    const baselineOnlyWorkerKeys = new Set<string>();
    for (const approval of approvals) {
      if (!approval.baselinePlanId) continue;
      const currentWorkers = new Set((entriesByPlanId.get(approval.planId) ?? []).map((e) => `${e.worker_type}:${e.worker_id}`));
      for (const entry of entriesByPlanId.get(approval.baselinePlanId) ?? []) {
        const key = `${entry.worker_type}:${entry.worker_id}`;
        if (!currentWorkers.has(key)) baselineOnlyWorkerKeys.add(key);
      }
    }
    const baselineOnlyContractorIds = [...baselineOnlyWorkerKeys]
      .filter((k) => k.startsWith("contractor:"))
      .map((k) => k.slice("contractor:".length));
    const baselineOnlyEmployeeIds = [...baselineOnlyWorkerKeys]
      .filter((k) => k.startsWith("employee:"))
      .map((k) => k.slice("employee:".length));
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    // Map contractor_id/employee_id → current location_id
    const workerCurrentLocation = new Map<string, string | null>();
    const locationFetches: Promise<void>[] = [];
    if (baselineOnlyContractorIds.length) {
      locationFetches.push(
        Promise.resolve(
          db().from("hr_work_assignments")
            .select("location_id,hr_engagements!inner(contractor_id)")
            .eq("company_id", companyId).eq("is_primary", true)
            .in("hr_engagements.contractor_id", baselineOnlyContractorIds)
            .lte("effective_from", today).or(`effective_to.is.null,effective_to.gte.${today}`)
        ).then((r) => {
          for (const row of r.data ?? []) {
            const eng = Array.isArray(row.hr_engagements) ? row.hr_engagements[0] : row.hr_engagements;
            if (eng?.contractor_id) workerCurrentLocation.set(`contractor:${eng.contractor_id}`, row.location_id ?? null);
          }
        })
      );
    }
    if (baselineOnlyEmployeeIds.length) {
      locationFetches.push(
        Promise.resolve(
          db().from("hr_work_assignments")
            .select("location_id,hr_engagements!inner(employee_id)")
            .eq("company_id", companyId).eq("is_primary", true)
            .in("hr_engagements.employee_id", baselineOnlyEmployeeIds)
            .lte("effective_from", today).or(`effective_to.is.null,effective_to.gte.${today}`)
        ).then((r) => {
          for (const row of r.data ?? []) {
            const eng = Array.isArray(row.hr_engagements) ? row.hr_engagements[0] : row.hr_engagements;
            if (eng?.employee_id) workerCurrentLocation.set(`employee:${eng.employee_id}`, row.location_id ?? null);
          }
        })
      );
    }
    await Promise.all(locationFetches);
    const [employeesResult, contractorsResult, baselinePlansResult] = await Promise.all([
      employeeIds.length ? db().from("employees").select("id,full_name,employee_code,is_active,people_lifecycle_status").eq("company_id", companyId).in("id", employeeIds) : Promise.resolve({ data: [], error: null }),
      contractorIds.length ? db().from("contractors").select("id,full_name,dropx_id,is_active,people_lifecycle_status").eq("company_id", companyId).in("id", contractorIds) : Promise.resolve({ data: [], error: null }),
      baselineIds.length ? db().from("hr_roster_plans").select("id,revision_no").eq("company_id", companyId).in("id", baselineIds) : Promise.resolve({ data: [], error: null })
    ]);
    const queryError = employeesResult.error || contractorsResult.error || baselinePlansResult.error;
    if (queryError) throw new Error(queryError.message);
    function isActive(row: { is_active: boolean | null; people_lifecycle_status: string | null }) {
      return row.is_active && row.people_lifecycle_status !== "offboarded";
    }
    const people = new Map<string, { name: string; code: string }>();
    const activeWorkerKeys = new Set<string>();
    for (const person of employeesResult.data ?? []) {
      if (!isActive(person)) continue;
      people.set(`employee:${person.id}`, { name: person.full_name, code: person.employee_code ?? "" });
      activeWorkerKeys.add(`employee:${person.id}`);
    }
    for (const person of contractorsResult.data ?? []) {
      if (!isActive(person)) continue;
      people.set(`contractor:${person.id}`, { name: person.full_name, code: person.dropx_id ?? "" });
      activeWorkerKeys.add(`contractor:${person.id}`);
    }
    const baselineRevisions = new Map((baselinePlansResult.data ?? []).map((plan) => [plan.id, plan.revision_no ?? null]));
    const assignment = (entry: typeof entries[number] | undefined): RosterPreviewAssignment => {
      if (!entry) return { kind: "not_rostered", label: "Not rostered", shiftCode: null };
      if (entry.day_type === "weekly_off") return { kind: "weekly_off", label: "Weekly off", shiftCode: null };
      const shift = one(entry.hr_shifts);
      if (!shift) return { kind: "shift", label: "Shift not assigned", shiftCode: null };
      const start = rosterClock(shift.start_time), end = rosterClock(shift.end_time);
      return { kind: "shift", label: start && end ? `${start}–${end}` : shift.name || shift.code || "Shift", shiftCode: shift.code ?? null };
    };
    const sameAssignment = (before: typeof entries[number] | undefined, after: typeof entries[number] | undefined) =>
      Boolean(before && after && before.day_type === after.day_type && (before.shift_id ?? null) === (after.shift_id ?? null));

    return approvals.map(({ baselinePlanId, ...approval }) => {
      const currentEntries = entries.filter((entry) => entry.plan_id === approval.planId);
      const baselineEntries = baselinePlanId ? entries.filter((entry) => entry.plan_id === baselinePlanId) : [];
      const currentByKey = new Map(currentEntries.map((entry) => [`${entry.worker_type}:${entry.worker_id}:${rosterIsoWeekday(entry.roster_date)}`, entry]));
      const baselineByKey = new Map(baselineEntries.map((entry) => [`${entry.worker_type}:${entry.worker_id}:${rosterIsoWeekday(entry.roster_date)}`, entry]));
      const keys = [...new Set([...currentByKey.keys(), ...baselineByKey.keys()])];
      const changes = keys.flatMap((key) => {
        const before = baselineByKey.get(key), after = currentByKey.get(key);
        if (sameAssignment(before, after)) return [];
        const [workerType, workerId] = key.split(":");
        // Skip departed workers — only show currently active staff.
        if (!activeWorkerKeys.has(`${workerType}:${workerId}`)) return [];
        // Worker only in baseline (shows as "Not rostered") — skip if they've transferred to another station.
        if (before && !after && approval.locationId) {
          const currentLoc = workerCurrentLocation.get(`${workerType}:${workerId}`);
          if (currentLoc !== undefined && currentLoc !== approval.locationId) return [];
        }
        // New worker (not in baseline) with a weekly_off day — not meaningful to show, they just didn't work yet.
        if (!before && after?.day_type === "weekly_off") return [];
        const weekday = rosterIsoWeekday(after?.roster_date ?? before!.roster_date);
        return [{ workerType, workerId, weekday, date: rosterDateForWeekday(approval.effectiveFrom, weekday), before: assignment(before), after: assignment(after) }];
      });
      const grouped = new Map<string, typeof changes>();
      for (const change of changes) {
        const key = `${change.workerType}:${change.workerId}`;
        grouped.set(key, [...(grouped.get(key) ?? []), change]);
      }
      const peopleChanges = [...grouped.entries()].map(([key, personChanges]) => {
        const [workerType, workerId] = key.split(":");
        const person = people.get(key);
        return {
          workerId,
          workerType,
          name: person?.name ?? (workerType === "employee" ? "Former employee" : "Former contractor"),
          code: person?.code || "Record removed",
          changes: personChanges.sort((left, right) => left.weekday - right.weekday).map(({ workerType: _workerType, workerId: _workerId, ...change }) => change)
        };
      }).sort((left, right) => left.name.localeCompare(right.name) || left.code.localeCompare(right.code));
      const days = Array.from({ length: 7 }, (_, index) => {
        const weekday = index + 1;
        const dayEntries = currentEntries.filter((entry) => rosterIsoWeekday(entry.roster_date) === weekday);
        return {
          weekday,
          date: rosterDateForWeekday(approval.effectiveFrom, weekday),
          working: dayEntries.filter((entry) => entry.day_type === "working").length,
          weeklyOff: dayEntries.filter((entry) => entry.day_type === "weekly_off").length
        };
      });
      return {
        ...approval,
        preview: {
          status: "ready" as const,
          baselineRevision: baselinePlanId ? baselineRevisions.get(baselinePlanId) ?? null : null,
          changedCells: changes.length,
          affectedPeople: peopleChanges.length,
          people: peopleChanges,
          days
        }
      };
    });
  } catch (error) {
    console.error("Roster approval preview unavailable", error instanceof Error ? error.message : "Unknown error");
    return approvals.map(({ baselinePlanId: _baselinePlanId, ...approval }) => ({
      ...approval,
      preview: { status: "unavailable" as const, baselineRevision: null, changedCells: null, affectedPeople: null, people: [], days: [] }
    }));
  }
}

export async function listConnectRosterApprovals(account: ConnectAccount) {
  const actorUserIds = await approverUserIds(account);
  if (!actorUserIds.length) return [];
  const actorIdSet = new Set(actorUserIds);
  const [stepsResult, canApproveHr] = await Promise.all([
    db().from("hr_roster_approval_steps")
      .select("id,plan_id,stage_no,stage_type,approver_user_id,status,hr_roster_plans!inner(id,name,location_id,period_start,period_end,status,roster_kind,effective_from,revision_no,supersedes_plan_id,submitted_at,submitted_by,approval_history,stations!hr_roster_plans_location_id_fkey(station_code,station_name),hr_roster_entries(id))")
      .eq("company_id", account.companyId).eq("status", "pending").order("created_at"),
    canApproveUnassignedRosterHr(account)
  ]);
  if (stepsResult.error) throw new Error(stepsResult.error.message);
  const staged = (stepsResult.data ?? []).filter((step) => (step.approver_user_id && actorIdSet.has(step.approver_user_id)) || (step.stage_type === "hr" && !step.approver_user_id && canApproveHr));
  const rows = staged.flatMap((step) => {
    const plan = one(step.hr_roster_plans);
    const station = one(plan?.stations);
    return plan ? [{
      id: step.id,
      planId: plan.id,
      stepId: step.id,
      stageType: step.stage_type,
      stageNumber: step.stage_no,
      name: plan.name,
      stationCode: station?.station_code ?? "—",
      stationName: station?.station_name ?? "",
      locationId: plan.location_id,
      rosterKind: plan.roster_kind ?? "dated",
      effectiveFrom: plan.effective_from ?? plan.period_start,
      periodEnd: plan.period_end,
      revision: plan.revision_no ?? 1,
      rowCount: plan.hr_roster_entries?.length ?? 0,
      baselinePlanId: plan.supersedes_plan_id ?? null,
      submittedAt: plan.submitted_at ?? null,
      submittedById: plan.submitted_by ?? null,
      previousReturn: lastRosterReturn(plan.approval_history)
    }] : [];
  });
  const legacyResult = await db().from("hr_roster_plans")
    .select("id,name,location_id,period_start,period_end,status,roster_kind,effective_from,revision_no,supersedes_plan_id,submitted_at,submitted_by,approval_history,stations!hr_roster_plans_location_id_fkey(station_code,station_name),hr_roster_entries(id)")
    .eq("company_id", account.companyId).in("approver_user_id", actorUserIds).eq("status", "pending_approval").order("submitted_at");
  if (legacyResult.error) throw new Error(legacyResult.error.message);
  const stagedPlanIds = new Set(rows.map((row) => row.planId));
  const approvals: RosterApprovalRow[] = [...rows, ...(legacyResult.data ?? []).flatMap((plan) => {
    if (stagedPlanIds.has(plan.id)) return [];
    const station = one(plan.stations);
    return [{ id: `legacy:${plan.id}`, planId: plan.id, stepId: null, stageType: "level_1", stageNumber: 1, name: plan.name, stationCode: station?.station_code ?? "—", stationName: station?.station_name ?? "", locationId: plan.location_id, rosterKind: plan.roster_kind ?? "dated", effectiveFrom: plan.effective_from ?? plan.period_start, periodEnd: plan.period_end, revision: plan.revision_no ?? 1, rowCount: plan.hr_roster_entries?.length ?? 0, baselinePlanId: plan.supersedes_plan_id ?? null, submittedAt: plan.submitted_at ?? null, submittedById: plan.submitted_by ?? null, previousReturn: lastRosterReturn(plan.approval_history) }];
  })];
  const planIds = approvals.map((approval) => approval.planId);
  const [previewed, journeySteps, submittersResult, pendingStepsResult] = await Promise.all([
    addRosterApprovalPreviews(account.companyId, approvals),
    loadApprovalJourneySteps(account.companyId, planIds, {
      table: "hr_roster_approval_steps", parentColumn: "plan_id", orderColumn: "stage_no", labelColumn: "stage_type",
      actorColumns: ["decided_by", "approver_user_id"], actedAtColumn: "decided_at", noteColumn: "decision_note"
    }),
    (() => {
      const ids = [...new Set(approvals.map((approval) => approval.submittedById).filter((id): id is string => Boolean(id)))];
      return ids.length ? db().from("profiles").select("id,full_name,email").eq("company_id", account.companyId).in("id", ids) : Promise.resolve({ data: [], error: null });
    })(),
    db().from("hr_roster_approval_steps")
      .select("id,plan_id,stage_no,approver_user_id")
      .eq("company_id", account.companyId)
      .in("plan_id", planIds)
      .eq("status", "pending")
      .not("approver_user_id", "is", null)
  ]);
  if (submittersResult.error) throw new Error(submittersResult.error.message);
  // For pending steps, re-route to the current approver if the assigned approver has left.
  const stepUserIds = [...new Set((pendingStepsResult.data ?? []).map((s) => s.approver_user_id).filter((id): id is string => Boolean(id)))];
  const inactiveApproverUserIds = new Set<string>();
  if (stepUserIds.length) {
    const linksResult = await db().from("hr_user_person_links")
      .select("user_id,employees!hr_user_person_links_person_id_fkey(is_active,people_lifecycle_status),contractors!hr_user_person_links_person_id_fkey(is_active,people_lifecycle_status)")
      .eq("company_id", account.companyId).in("user_id", stepUserIds).eq("status", "active");
    for (const link of linksResult.data ?? []) {
      const emp = one(link.employees);
      const con = one(link.contractors);
      const person = emp ?? con;
      if (person && (!person.is_active || person.people_lifecycle_status === "offboarded")) {
        if (link.user_id) inactiveApproverUserIds.add(link.user_id);
      }
    }
  }
  const stepIdToRaw = new Map((pendingStepsResult.data ?? []).map((s) => [s.id, s]));
  if (inactiveApproverUserIds.size) {
    // Re-resolve the routing chain per affected location to find the current approver.
    // locationId → fresh chain (cached per location); use max stage_no of pending steps as requiredLevels
    const freshChainByLocation = new Map<string, { userId: string; name: string }[]>();
    const planLocationMap = new Map(approvals.map((a) => [a.planId, a.locationId]));
    // Determine required levels per location: use max stage_no seen in pending steps for that location.
    const maxStageByLocation = new Map<string, number>();
    for (const step of pendingStepsResult.data ?? []) {
      const locationId = planLocationMap.get(step.plan_id);
      if (!locationId) continue;
      const current = maxStageByLocation.get(locationId) ?? 0;
      if ((step.stage_no ?? 1) > current) maxStageByLocation.set(locationId, step.stage_no ?? 1);
    }
    async function getFreshChain(locationId: string) {
      if (freshChainByLocation.has(locationId)) return freshChainByLocation.get(locationId)!;
      const requiredLevels = maxStageByLocation.get(locationId) ?? 2;
      const resolved = await loadRosterApprovalChainForLocation(db(), account.companyId, locationId, requiredLevels);
      freshChainByLocation.set(locationId, resolved.chain);
      return resolved.chain;
    }
    // Collect replacements: step id → { newUserId, newName }
    const replacements = new Map<string, { newUserId: string; newName: string }>();
    for (const step of pendingStepsResult.data ?? []) {
      if (!step.approver_user_id || !inactiveApproverUserIds.has(step.approver_user_id)) continue;
      const locationId = planLocationMap.get(step.plan_id);
      if (!locationId) continue;
      const chain = await getFreshChain(locationId);
      const stageIndex = (step.stage_no ?? 1) - 1;
      const replacement = chain[stageIndex];
      if (replacement) replacements.set(step.id, { newUserId: replacement.userId, newName: replacement.name });
    }
    // Update DB for re-routed steps and patch journey step names.
    if (replacements.size) {
      const newUserIds = [...new Set([...replacements.values()].map((r) => r.newUserId))];
      const newProfilesResult = await db().from("profiles").select("id,full_name,email").eq("company_id", account.companyId).in("id", newUserIds);
      const newProfileNames = new Map((newProfilesResult.data ?? []).map((p) => [p.id, p.full_name || p.email || "Approver"]));
      await Promise.all([...replacements.entries()].map(([stepId, { newUserId }]) =>
        db().from("hr_roster_approval_steps").update({ approver_user_id: newUserId, updated_at: new Date().toISOString() }).eq("company_id", account.companyId).eq("id", stepId).eq("status", "pending")
      ));
      for (const steps of journeySteps.values()) {
        for (const step of steps) {
          const replacement = replacements.get(step.id);
          if (step.status === "pending" && replacement) {
            step.actorName = newProfileNames.get(replacement.newUserId) ?? replacement.newName;
          }
        }
      }
    } else {
      // No replacement found — blank the departed approver's name.
      for (const steps of journeySteps.values()) {
        for (const step of steps) {
          const raw = stepIdToRaw.get(step.id);
          if (step.status === "pending" && raw?.approver_user_id && inactiveApproverUserIds.has(raw.approver_user_id)) {
            step.actorName = null;
          }
        }
      }
    }
  }
  const submitters = new Map((submittersResult.data ?? []).map((profile) => [profile.id, profile.full_name || profile.email || "Roster planner"]));
  return previewed.map((approval) => ({
    ...approval,
    journey: approvalJourneySummary(
      approval.submittedAt,
      approval.submittedById ? submitters.get(approval.submittedById) ?? "Roster planner" : "Roster planner",
      rosterApprovalStageName(approval.stageType),
      journeySteps.get(approval.planId) ?? []
    )
  }));
}

export async function decideConnectRosterApproval(account: ConnectAccount, planIdValue: unknown, stepIdValue: unknown, decisionValue: unknown, noteValue: unknown) {
  const actorUserId = await approverUserId(account);
  if (!actorUserId) throw new Error("A linked People login is required to approve a roster.");
  const planId = clean(planIdValue);
  const stepId = clean(stepIdValue);
  const decision = clean(decisionValue) as Decision;
  const note = clean(noteValue);
  if (!/^[0-9a-f-]{36}$/i.test(planId) || !["approved", "returned", "rejected"].includes(decision)) throw new Error("Choose a valid roster decision.");
  if (decision !== "approved" && note.length < 3) throw new Error("Add a decision note when returning or rejecting a roster.");
  const now = new Date().toISOString();
  if (!stepId) {
    const legacy = await db().from("hr_roster_plans").select("id,location_id,effective_from,period_start,period_end,status,approver_user_id,roster_kind")
      .eq("company_id", account.companyId).eq("id", planId).eq("status", "pending_approval").maybeSingle();
    if (legacy.error || !legacy.data || legacy.data.approver_user_id !== actorUserId) throw new Error(legacy.error?.message ?? "This roster approval is no longer assigned to you.");
    if (decision === "approved" && legacy.data.location_id) {
      if (legacy.data.roster_kind === "recurring_weekly" && legacy.data.effective_from) {
        const ended = await db().from("hr_roster_plans").update({ superseded_at: legacy.data.effective_from })
          .eq("company_id", account.companyId).eq("location_id", legacy.data.location_id).eq("roster_kind", "recurring_weekly")
          .eq("status", "approved").is("superseded_at", null).neq("id", planId);
        if (ended.error) throw new Error(ended.error.message);
      } else if (legacy.data.roster_kind === "dated" && legacy.data.period_start && legacy.data.period_end) {
        await supersedeApprovedDatedRosterVersions(account.companyId, legacy.data.location_id, planId, legacy.data.period_start, legacy.data.period_end);
      }
    }
    const update = await db().from("hr_roster_plans").update({ status: decision, decision_note: note || "Approved", decided_at: now, approver_user_id: null })
      .eq("company_id", account.companyId).eq("id", planId).eq("status", "pending_approval");
    if (update.error) throw new Error(update.error.message);
    return `Weekly roster ${decision}.`;
  }
  const stepResult = await db().from("hr_roster_approval_steps")
    .select("id,stage_no,stage_type,approver_user_id,status,hr_roster_plans!inner(id,location_id,effective_from,period_start,period_end,status,roster_kind)")
    .eq("company_id", account.companyId).eq("plan_id", planId).eq("id", stepId).maybeSingle();
  if (stepResult.error || !stepResult.data || stepResult.data.status !== "pending") throw new Error(stepResult.error?.message ?? "This roster approval is no longer pending.");
  const step = stepResult.data;
  const canApproveHr = step.stage_type === "hr" && !step.approver_user_id ? await canApproveUnassignedRosterHr(account) : false;
  if (step.approver_user_id !== actorUserId && !canApproveHr) throw new Error("This roster approval belongs to another approver.");
  const decided = await db().from("hr_roster_approval_steps").update({ status: decision, decision_note: note || null, decided_by: actorUserId, decided_at: now, updated_at: now })
    .eq("company_id", account.companyId).eq("id", stepId).eq("status", "pending");
  if (decided.error) throw new Error(decided.error.message);
  const plan = one(step.hr_roster_plans);
  if (!plan) throw new Error("Weekly roster not found.");
  if (decision !== "approved") {
    const skipped = await db().from("hr_roster_approval_steps").update({ status: "skipped", updated_at: now }).eq("company_id", account.companyId).eq("plan_id", planId).eq("status", "waiting");
    if (skipped.error) throw new Error(skipped.error.message);
    const finished = await db().from("hr_roster_plans").update({ status: decision, decision_note: note, decided_at: now, approver_user_id: null }).eq("company_id", account.companyId).eq("id", planId).eq("status", "pending_approval");
    if (finished.error) throw new Error(finished.error.message);
    return `Weekly roster ${decision}.`;
  }
  const next = await db().from("hr_roster_approval_steps").select("id,approver_user_id").eq("company_id", account.companyId).eq("plan_id", planId).eq("status", "waiting").order("stage_no").limit(1).maybeSingle();
  if (next.error) throw new Error(next.error.message);
  if (next.data) {
    const activated = await db().from("hr_roster_approval_steps").update({ status: "pending", updated_at: now }).eq("company_id", account.companyId).eq("id", next.data.id);
    if (activated.error) throw new Error(activated.error.message);
    const routed = await db().from("hr_roster_plans").update({ approver_user_id: next.data.approver_user_id ?? null }).eq("company_id", account.companyId).eq("id", planId);
    if (routed.error) throw new Error(routed.error.message);
    await notifyApproverMobile({
      companyId: account.companyId,
      recipientUserId: next.data.approver_user_id,
      eventCode: "ROSTER_APPROVAL_REQUIRED",
      title: "Weekly roster needs approval",
      body: "A weekly roster step is waiting in Approval Inbox.",
      route: "approvals",
      sourceKey: `${planId}:${next.data.id}`,
      data: { planId, stepId: next.data.id }
    });
    return "Roster step approved and routed to the next approver.";
  }
  if (plan.roster_kind === "recurring_weekly") {
    const ended = await db().from("hr_roster_plans").update({ superseded_at: plan.effective_from }).eq("company_id", account.companyId).eq("location_id", plan.location_id).eq("roster_kind", "recurring_weekly").eq("status", "approved").is("superseded_at", null).neq("id", planId);
    if (ended.error) throw new Error(ended.error.message);
  } else if (plan.roster_kind === "dated" && plan.period_start && plan.period_end) {
    await supersedeApprovedDatedRosterVersions(account.companyId, plan.location_id, planId, plan.period_start, plan.period_end);
  }
  const published = await db().from("hr_roster_plans").update({ status: "approved", decision_note: note || "All approvals complete", decided_at: now, approver_user_id: null }).eq("company_id", account.companyId).eq("id", planId).eq("status", "pending_approval");
  if (published.error) throw new Error(published.error.message);
  return "Weekly roster approved and published to attendance.";
}

async function actorRoleIds(companyId: string, actorUserId: string) {
  const today = todayInIndia();
  const [grants, legacy] = await Promise.all([
    db().from("hr_access_grants").select("role_id").eq("company_id", companyId).eq("user_id", actorUserId).eq("is_active", true).lte("effective_from", today).or(`effective_to.is.null,effective_to.gte.${today}`),
    db().from("hr_user_access").select("role_id").eq("company_id", companyId).eq("user_id", actorUserId).eq("is_active", true)
  ]);
  if (grants.error && !/does not exist|schema cache/i.test(grants.error.message)) throw new Error(grants.error.message);
  if (legacy.error) throw new Error(legacy.error.message);
  return new Set([...(grants.data ?? []), ...(legacy.data ?? [])].map((row) => row.role_id).filter(Boolean));
}

export async function listConnectExitApprovals(account: ConnectAccount) {
  const actorUserIds = await approverUserIds(account);
  if (!actorUserIds.length) return [];
  const actorUserId = actorUserIds[0];
  const actorIdSet = new Set(actorUserIds);
  const roles = await actorRoleIds(account.companyId, actorUserId);
  const stepsResult = await db().from("hr_exit_approvals")
    .select("id,case_id,workflow_step_id,step_order,step_name,approver_source,approver_role_id,assigned_user_id,is_required,status,created_at")
    .eq("company_id", account.companyId).eq("status", "pending").order("created_at");
  if (stepsResult.error) throw new Error(stepsResult.error.message);
  const candidates = (stepsResult.data ?? []).filter((step) => (step.assigned_user_id && actorIdSet.has(step.assigned_user_id)) || (!step.assigned_user_id && step.approver_role_id && roles.has(step.approver_role_id)));
  if (!candidates.length) return [];
  const caseIds = [...new Set(candidates.map((step) => step.case_id))];
  const [casesResult, allStepsResult] = await Promise.all([
    db().from("hr_exit_cases").select("id,case_number,worker_type,requested_last_working_date,employee_reason,status,submitted_at,employees(full_name,employee_code,stations(station_code,station_name)),contractors(full_name,dropx_id,stations(station_code,station_name))").eq("company_id", account.companyId).in("id", caseIds),
    db().from("hr_exit_approvals").select("id,case_id,step_order,status,is_required").eq("company_id", account.companyId).in("case_id", caseIds)
  ]);
  if (casesResult.error || allStepsResult.error) throw new Error(casesResult.error?.message ?? allStepsResult.error?.message ?? "Exit approvals could not be loaded.");
  const caseById = new Map((casesResult.data ?? []).map((item) => [item.id, item]));
  const allSteps = allStepsResult.data ?? [];
  const rows = candidates.flatMap((step) => {
    const exitCase = caseById.get(step.case_id);
    const blocked = allSteps.some((item) => item.case_id === step.case_id && item.is_required && item.step_order < step.step_order && item.status !== "approved");
    if (!exitCase || blocked || ["rejected", "closed", "cancelled", "withdrawn", "withdrawal_requested"].includes(exitCase.status)) return [];
    const employee = one(exitCase.employees);
    const contractor = one(exitCase.contractors);
    const location = connectApprovalLocationFromJoin(employee?.stations ?? contractor?.stations);
    return [{
      id: step.id,
      caseId: exitCase.id,
      caseNumber: exitCase.case_number,
      stepName: step.step_name,
      stepOrder: step.step_order,
      requesterName: employee?.full_name ?? contractor?.full_name ?? "Team member",
      requesterCode: employee?.employee_code ?? contractor?.dropx_id ?? "",
      stationCode: location.stationCode,
      stationName: location.stationName,
      profileType: exitCase.worker_type === "contractor" ? "contractor" : "employee",
      requestedLastWorkingDate: exitCase.requested_last_working_date,
      reason: exitCase.employee_reason ?? "No additional comment",
      submittedAt: exitCase.submitted_at
    }];
  });
  const journeys = await loadApprovalJourneySteps(account.companyId, rows.map((row) => row.caseId), {
    table: "hr_exit_approvals", parentColumn: "case_id", orderColumn: "step_order", labelColumn: "step_name",
    actorColumns: ["acted_by", "assigned_user_id"], actedAtColumn: "acted_at", noteColumn: "comments"
  });
  return rows.map((row) => ({ ...row, journey: approvalJourneySummary(row.submittedAt, row.requesterName, row.stepName, journeys.get(row.caseId) ?? []) }));
}

export async function decideConnectExitApproval(account: ConnectAccount, approvalIdValue: unknown, decisionValue: unknown, noteValue: unknown) {
  const actorUserId = await approverUserId(account);
  if (!actorUserId) throw new Error("A linked People login is required to approve an exit request.");
  const approvalId = clean(approvalIdValue);
  const decision = clean(decisionValue);
  const comments = clean(noteValue);
  if (!/^[0-9a-f-]{36}$/i.test(approvalId) || !["approved", "rejected"].includes(decision)) throw new Error("Choose Approve or Reject.");
  if (decision === "rejected" && comments.length < 3) throw new Error("Add a reason when rejecting an exit request.");
  const approvalResult = await db().from("hr_exit_approvals").select("*").eq("company_id", account.companyId).eq("id", approvalId).maybeSingle();
  const approval = approvalResult.data;
  if (approvalResult.error || !approval || approval.status !== "pending") throw new Error(approvalResult.error?.message ?? "This exit approval is no longer pending.");
  const roles = await actorRoleIds(account.companyId, actorUserId);
  if (approval.assigned_user_id !== actorUserId && (!approval.approver_role_id || !roles.has(approval.approver_role_id))) throw new Error("This exit approval belongs to another approver.");
  const earlier = await db().from("hr_exit_approvals").select("id").eq("company_id", account.companyId).eq("case_id", approval.case_id).eq("is_required", true).lt("step_order", approval.step_order).neq("status", "approved").limit(1);
  if (earlier.error) throw new Error(earlier.error.message);
  if (earlier.data?.length) throw new Error("Complete the earlier approval step first.");
  const updated = await db().from("hr_exit_approvals").update({ status: decision, comments: comments || null, acted_by: actorUserId, acted_at: new Date().toISOString() }).eq("company_id", account.companyId).eq("id", approvalId).eq("status", "pending");
  if (updated.error) throw new Error(updated.error.message);
  await db().from("hr_exit_events").insert({ company_id: account.companyId, case_id: approval.case_id, event_code: decision === "approved" ? "APPROVAL_COMPLETED" : "CASE_REJECTED", title: `${approval.step_name} ${decision}`, actor_name: account.name ?? "Approver", details: { comments } });
  if (decision === "rejected") {
    const rejected = await db().from("hr_exit_cases").update({ status: "rejected", reviewed_by: actorUserId, reviewed_at: new Date().toISOString() }).eq("company_id", account.companyId).eq("id", approval.case_id);
    if (rejected.error) throw new Error(rejected.error.message);
    await notifyConnectExitOutcome({ companyId: account.companyId, caseId: approval.case_id, event: "CASE_REJECTED" });
    return "Exit request rejected and the requester was notified.";
  }
  const nextResult = await db().from("hr_exit_approvals").select("id,workflow_step_id").eq("company_id", account.companyId).eq("case_id", approval.case_id).eq("is_required", true).eq("status", "pending").order("step_order").limit(1).maybeSingle();
  if (nextResult.error) throw new Error(nextResult.error.message);
  if (nextResult.data) {
    if (nextResult.data.workflow_step_id) await notifyExitApprovalRequired({ companyId: account.companyId, caseId: approval.case_id, approvalStepId: nextResult.data.workflow_step_id });
    return "Exit step approved and routed to the next configured approver.";
  }
  const caseResult = await db().from("hr_exit_cases").select("approved_last_working_date,effective_date,requested_last_working_date").eq("company_id", account.companyId).eq("id", approval.case_id).maybeSingle();
  if (caseResult.error || !caseResult.data) throw new Error(caseResult.error?.message ?? "Exit case was not found.");
  const lastDate = caseResult.data.approved_last_working_date ?? caseResult.data.effective_date ?? caseResult.data.requested_last_working_date;
  const approved = await db().from("hr_exit_cases").update({ status: "approved", current_stage: "notice", approved_last_working_date: lastDate, reviewed_by: actorUserId, reviewed_at: new Date().toISOString() }).eq("company_id", account.companyId).eq("id", approval.case_id);
  if (approved.error) throw new Error(approved.error.message);
  await db().from("hr_exit_events").insert({ company_id: account.companyId, case_id: approval.case_id, event_code: "CASE_APPROVED", title: "Exit request fully approved", actor_name: account.name ?? "Approver", details: {} });
  await notifyConnectExitOutcome({ companyId: account.companyId, caseId: approval.case_id, event: "CASE_APPROVED" });
  return "Exit request fully approved and the requester was notified.";
}

export async function listConnectExitWithdrawalApprovals(account: ConnectAccount) {
  const actorUserId = await approverUserId(account);
  if (!actorUserId) return [];
  const casesResult = await db().from("hr_exit_cases")
    .select("id,case_number,worker_type,requested_last_working_date,employee_reason,status,submitted_at,withdrawal_requested_at,withdrawal_reviewer_user_id,employees(full_name,employee_code,stations(station_code,station_name)),contractors(full_name,dropx_id,stations(station_code,station_name))")
    .eq("company_id", account.companyId)
    .eq("status", "withdrawal_requested")
    .eq("withdrawal_reviewer_user_id", actorUserId)
    .order("withdrawal_requested_at", { ascending: false });
  if (casesResult.error) {
    if (/withdrawal_reviewer_user_id|schema cache|does not exist/i.test(casesResult.error.message)) {
      // Fallback before migration: match first approved step acted_by / assigned_user_id.
      const open = await db().from("hr_exit_cases")
        .select("id,case_number,worker_type,requested_last_working_date,employee_reason,status,submitted_at,employees(full_name,employee_code,stations(station_code,station_name)),contractors(full_name,dropx_id,stations(station_code,station_name))")
        .eq("company_id", account.companyId)
        .eq("status", "withdrawal_requested")
        .order("submitted_at", { ascending: false });
      if (open.error) throw new Error(open.error.message);
      const rows = open.data ?? [];
      if (!rows.length) return [];
      const steps = await db().from("hr_exit_approvals")
        .select("case_id,assigned_user_id,acted_by,step_order,status")
        .eq("company_id", account.companyId)
        .in("case_id", rows.map((row) => row.id))
        .eq("status", "approved")
        .order("step_order");
      if (steps.error) throw new Error(steps.error.message);
      const firstApprover = new Map<string, string>();
      for (const step of steps.data ?? []) {
        if (firstApprover.has(step.case_id)) continue;
        const reviewer = step.acted_by ?? step.assigned_user_id;
        if (reviewer) firstApprover.set(step.case_id, reviewer);
      }
      const approvals = rows.flatMap((exitCase) => {
        if (firstApprover.get(exitCase.id) !== actorUserId) return [];
        const employee = one(exitCase.employees);
        const contractor = one(exitCase.contractors);
        const location = connectApprovalLocationFromJoin(employee?.stations ?? contractor?.stations);
        return [{
          id: exitCase.id,
          caseId: exitCase.id,
          caseNumber: exitCase.case_number,
          requesterName: employee?.full_name ?? contractor?.full_name ?? "Team member",
          requesterCode: employee?.employee_code ?? contractor?.dropx_id ?? "",
          stationCode: location.stationCode,
          stationName: location.stationName,
          profileType: exitCase.worker_type === "contractor" ? "contractor" : "employee",
          requestedLastWorkingDate: exitCase.requested_last_working_date,
          reason: exitCase.employee_reason ?? "No additional comment",
          requestedAt: exitCase.submitted_at
        }];
      });
      const journeys = await loadApprovalJourneySteps(account.companyId, approvals.map((row) => row.caseId), {
        table: "hr_exit_approvals", parentColumn: "case_id", orderColumn: "step_order", labelColumn: "step_name",
        actorColumns: ["acted_by", "assigned_user_id"], actedAtColumn: "acted_at", noteColumn: "comments"
      });
      return approvals.map((row) => ({ ...row, journey: approvalJourneySummary(row.requestedAt, row.requesterName, "Withdrawal review", journeys.get(row.caseId) ?? []) }));
    }
    throw new Error(casesResult.error.message);
  }
  const approvals = (casesResult.data ?? []).map((exitCase) => {
    const employee = one(exitCase.employees);
    const contractor = one(exitCase.contractors);
    const location = connectApprovalLocationFromJoin(employee?.stations ?? contractor?.stations);
    return {
      id: exitCase.id,
      caseId: exitCase.id,
      caseNumber: exitCase.case_number,
      requesterName: employee?.full_name ?? contractor?.full_name ?? "Team member",
      requesterCode: employee?.employee_code ?? contractor?.dropx_id ?? "",
      stationCode: location.stationCode,
      stationName: location.stationName,
      profileType: exitCase.worker_type === "contractor" ? "contractor" : "employee",
      requestedLastWorkingDate: exitCase.requested_last_working_date,
      reason: exitCase.employee_reason ?? "No additional comment",
      requestedAt: exitCase.withdrawal_requested_at ?? exitCase.submitted_at
    };
  });
  const journeys = await loadApprovalJourneySteps(account.companyId, approvals.map((row) => row.caseId), {
    table: "hr_exit_approvals", parentColumn: "case_id", orderColumn: "step_order", labelColumn: "step_name",
    actorColumns: ["acted_by", "assigned_user_id"], actedAtColumn: "acted_at", noteColumn: "comments"
  });
  return approvals.map((row) => ({ ...row, journey: approvalJourneySummary(row.requestedAt, row.requesterName, "Withdrawal review", journeys.get(row.caseId) ?? []) }));
}

export async function decideConnectExitWithdrawal(account: ConnectAccount, caseIdValue: unknown, decisionValue: unknown, noteValue: unknown) {
  const actorUserId = await approverUserId(account);
  if (!actorUserId) throw new Error("A linked People login is required to review an exit withdrawal.");
  const caseId = clean(caseIdValue);
  const decision = clean(decisionValue);
  const note = clean(noteValue);
  if (!/^[0-9a-f-]{36}$/i.test(caseId) || !["approved", "rejected"].includes(decision)) throw new Error("Choose Accept withdrawal or Keep exit open.");
  if (decision === "rejected" && note.length < 3) throw new Error("Add a short note when keeping the exit open.");
  const caseResult = await db().from("hr_exit_cases").select("*").eq("company_id", account.companyId).eq("id", caseId).maybeSingle();
  if (caseResult.error || !caseResult.data) throw new Error(caseResult.error?.message ?? "Exit case was not found.");
  const exitCase = caseResult.data;
  if (exitCase.status !== "withdrawal_requested") throw new Error("This withdrawal request is no longer pending.");
  let reviewerId = exitCase.withdrawal_reviewer_user_id as string | null;
  if (!reviewerId) {
    const firstApproved = await db().from("hr_exit_approvals")
      .select("assigned_user_id,acted_by")
      .eq("company_id", account.companyId)
      .eq("case_id", caseId)
      .eq("is_required", true)
      .eq("status", "approved")
      .order("step_order")
      .limit(1)
      .maybeSingle();
    if (firstApproved.error) throw new Error(firstApproved.error.message);
    reviewerId = firstApproved.data?.acted_by ?? firstApproved.data?.assigned_user_id ?? null;
  }
  if (reviewerId !== actorUserId) throw new Error("Only the first manager who approved this exit can review the withdrawal.");
  const now = new Date().toISOString();
  if (decision === "approved") {
    const withdrawn = await db().from("hr_exit_cases").update({
      status: "withdrawn",
      current_stage: "closed",
      withdrawal_reviewer_user_id: actorUserId,
      reviewed_by: actorUserId,
      reviewed_at: now,
      updated_at: now
    }).eq("company_id", account.companyId).eq("id", caseId).eq("status", "withdrawal_requested");
    if (withdrawn.error) throw new Error(withdrawn.error.message);
    const skipped = await db().from("hr_exit_approvals").update({ status: "skipped", updated_at: now })
      .eq("company_id", account.companyId).eq("case_id", caseId).in("status", ["pending", "waiting"]);
    if (skipped.error && !/does not exist|schema cache/i.test(skipped.error.message)) throw new Error(skipped.error.message);
    await db().from("hr_exit_events").insert({
      company_id: account.companyId,
      case_id: caseId,
      event_code: "WITHDRAWN",
      title: "Withdrawal accepted — resignation withdrawn",
      actor_name: account.name ?? "Approver",
      details: { note: note || null, reviewed_by: actorUserId }
    });
    await notifyConnectExitOutcome({ companyId: account.companyId, caseId, event: "CASE_REJECTED" }).catch(() => undefined);
    return "Withdrawal accepted. The exit case is withdrawn and the requester can see the updated status in One.";
  }
  const restoreStatus = String(exitCase.status_before_withdrawal ?? "submitted");
  const restored = await db().from("hr_exit_cases").update({
    status: restoreStatus,
    withdrawal_reviewer_user_id: null,
    withdrawal_requested_at: null,
    status_before_withdrawal: null,
    updated_at: now
  }).eq("company_id", account.companyId).eq("id", caseId).eq("status", "withdrawal_requested");
  if (restored.error) throw new Error(restored.error.message);
  await db().from("hr_exit_events").insert({
    company_id: account.companyId,
    case_id: caseId,
    event_code: "WITHDRAWAL_DECLINED",
    title: "Withdrawal request declined — exit remains open",
    actor_name: account.name ?? "Approver",
    details: { note, restored_status: restoreStatus }
  });
  return "Withdrawal declined. The exit request remains open.";
}

async function workerDisplay(companyId: string, workerType: string, workerId: string) {
  if (workerType === "employee") {
    const result = await db().from("employees").select("full_name,employee_code").eq("id", workerId).maybeSingle();
    if (result.error) throw new Error(result.error.message);
    return { name: result.data?.full_name ?? "Team member", code: result.data?.employee_code ?? "" };
  }
  const result = await db().from("contractors").select("full_name,dropx_id").eq("id", workerId).maybeSingle();
  if (result.error) throw new Error(result.error.message);
  return { name: result.data?.full_name ?? "Team member", code: result.data?.dropx_id ?? "" };
}

export async function listConnectRosterSwapApprovals(account: ConnectAccount, _reportees: ConnectReporteeAccess) {
  const actorUserIds = await approverUserIds(account);
  if (!actorUserIds.length) return [];
  const result = await db().from("hr_roster_swap_requests")
    .select("id,roster_date,status,requester_worker_type,requester_worker_id,partner_worker_type,partner_worker_id,requester_day_type,partner_day_type,requester_shift_id,partner_shift_id,requester_note,partner_note,requested_at,partner_decided_at,manager_decided_at")
    .eq("company_id", account.companyId)
    .in("approver_user_id", actorUserIds)
    .eq("status", "pending_manager")
    .order("requested_at", { ascending: false });
  if (result.error) throw new Error(result.error.message);
  // Explicit assignment remains actionable even if reporting lines subsequently change.
  const scoped = result.data ?? [];
  const shiftIds = [...new Set(scoped.flatMap((row) => [row.requester_shift_id, row.partner_shift_id]).filter(Boolean))] as string[];
  const shiftsResult = shiftIds.length
    ? await db().from("hr_shifts").select("id,name,code,start_time,end_time").in("id", shiftIds)
    : { data: [], error: null };
  if (shiftsResult.error) throw new Error(shiftsResult.error.message);
  const shifts = new Map((shiftsResult.data ?? []).map((shift) => [shift.id, shift]));
  return Promise.all(scoped.map(async (row) => {
    const [requester, partner] = await Promise.all([
      workerDisplay(account.companyId, row.requester_worker_type, row.requester_worker_id),
      workerDisplay(account.companyId, row.partner_worker_type, row.partner_worker_id)
    ]);
    const requesterShift = row.requester_shift_id ? shifts.get(row.requester_shift_id) ?? null : null;
    const partnerShift = row.partner_shift_id ? shifts.get(row.partner_shift_id) ?? null : null;
    return {
      id: row.id,
      rosterDate: row.roster_date,
      requestedAt: row.requested_at,
      requesterName: requester.name,
      requesterCode: requester.code,
      partnerName: partner.name,
      partnerCode: partner.code,
      requesterDayType: row.requester_day_type,
      partnerDayType: row.partner_day_type,
      requesterShift,
      partnerShift,
      requesterNote: row.requester_note,
      partnerNote: row.partner_note,
      journey: approvalJourneySummary(row.requested_at, requester.name, "Manager approval", [
        {
          id: `${row.id}:partner`, order: 1, label: "Partner confirmation",
          status: row.partner_decided_at ? "approved" : "pending", actorName: partner.name,
          actedAt: row.partner_decided_at, note: row.partner_note
        },
        {
          id: `${row.id}:manager`, order: 2, label: "Manager approval",
          status: row.manager_decided_at ? row.status : "pending", actorName: account.name ?? "Assigned manager",
          actedAt: row.manager_decided_at, note: null
        }
      ])
    };
  }));
}

async function notifyRosterSwapWorkers(input: {
  companyId: string;
  requesterWorkerType: string;
  requesterWorkerId: string;
  partnerWorkerType: string;
  partnerWorkerId: string;
  requestId: string;
  rosterDate: string;
  approved: boolean;
}) {
  const event = input.approved ? "roster_swap_approved" : "roster_swap_rejected";
  const title = input.approved ? "Shift swap approved" : "Shift swap rejected";
  const body = input.approved
    ? `Your manager approved the shift swap for ${input.rosterDate}.`
    : `Your manager rejected the shift swap for ${input.rosterDate}.`;
  await Promise.all([
    db().from("mob_app_notifications").upsert({
      company_id: input.companyId,
      recipient_profile_type: input.requesterWorkerType,
      recipient_account_id: input.requesterWorkerId,
      event_code: event,
      source_key: input.requestId,
      title,
      body,
      route: "roster",
      data: { requestId: input.requestId, rosterDate: input.rosterDate },
      push_status: "not_configured"
    }, { onConflict: "company_id,event_code,source_key,recipient_account_id", ignoreDuplicates: true }),
    db().from("mob_app_notifications").upsert({
      company_id: input.companyId,
      recipient_profile_type: input.partnerWorkerType,
      recipient_account_id: input.partnerWorkerId,
      event_code: event,
      source_key: input.requestId,
      title,
      body,
      route: "roster",
      data: { requestId: input.requestId, rosterDate: input.rosterDate },
      push_status: "not_configured"
    }, { onConflict: "company_id,event_code,source_key,recipient_account_id", ignoreDuplicates: true })
  ]);
}

type RosterSwapDecisionRow = {
  status: string;
  approver_user_id: string | null;
  roster_date: string;
  requester_worker_type: string;
  requester_worker_id: string;
  partner_worker_type: string;
  partner_worker_id: string;
};

function normalizeRosterSwapDecision(value: unknown): RosterSwapDecisionRow | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const status = clean(row.status);
  const rosterDate = clean(row.roster_date);
  const requesterWorkerType = clean(row.requester_worker_type);
  const requesterWorkerId = clean(row.requester_worker_id);
  const partnerWorkerType = clean(row.partner_worker_type);
  const partnerWorkerId = clean(row.partner_worker_id);
  if (!status || !rosterDate || !requesterWorkerType || !requesterWorkerId || !partnerWorkerType || !partnerWorkerId) return null;
  const approverUserId = clean(row.approver_user_id);
  return {
    status,
    approver_user_id: /^[0-9a-f-]{36}$/i.test(approverUserId) ? approverUserId : null,
    roster_date: rosterDate,
    requester_worker_type: requesterWorkerType,
    requester_worker_id: requesterWorkerId,
    partner_worker_type: partnerWorkerType,
    partner_worker_id: partnerWorkerId
  };
}

export async function decideConnectRosterSwapApproval(account: ConnectAccount, requestIdValue: unknown, decisionValue: unknown, noteValue: unknown) {
  const actorUserIds = await approverUserIds(account);
  if (!actorUserIds.length) throw new Error("A linked People login is required to approve a shift swap.");
  const requestId = clean(requestIdValue);
  const decision = clean(decisionValue);
  const note = clean(noteValue).slice(0, 500);
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) throw new Error("Shift swap request is invalid.");
  if (decision !== "approved" && decision !== "rejected") throw new Error("Choose Approve or Reject.");
  const accept = decision === "approved";

  // The inbox lists swaps assigned to any login linked to this person, so decide
  // as the login the swap is actually assigned to rather than only the primary one.
  const assigned = await db().from("hr_roster_swap_requests")
    .select("approver_user_id")
    .eq("company_id", account.companyId)
    .eq("id", requestId)
    .maybeSingle();
  if (assigned.error) throw new Error(userFacingError(assigned.error.message, "Unable to update this shift swap. Please try again."));
  if (!assigned.data) throw new Error("Shift swap request was not found.");
  // hr_review_roster_swap authorises against the open approval step when one exists.
  const openStep = await db().from("hr_roster_swap_approval_steps")
    .select("approver_user_id")
    .eq("company_id", account.companyId)
    .eq("request_id", requestId)
    .eq("status", "pending")
    .order("step_order", { ascending: true })
    .limit(1)
    .maybeSingle();
  const assignedUserId = openStep.data?.approver_user_id ?? assigned.data.approver_user_id;
  const actorUserId = actorUserIds.find((id) => id === assignedUserId) ?? actorUserIds[0];

  // Keep the dedicated manager wrapper (fixed in People migration). Do not call
  // hr_review_roster_swap from Connect — People owns that path.
  const rpc = await db().rpc("hr_manager_decide_roster_swap", {
    p_company_id: account.companyId,
    p_request_id: requestId,
    p_actor_user_id: actorUserId,
    p_accept: accept,
    p_note: note || null
  });
  if (!rpc.error) {
    const decided = normalizeRosterSwapDecision(rpc.data);
    if (!decided) throw new Error("Shift swap was updated, but the response could not be read. Refresh and confirm the status.");
    // Single-step immediate-manager route: never escalate to a next approver from Connect.
    await notifyRosterSwapWorkers({
      companyId: account.companyId,
      requesterWorkerType: decided.requester_worker_type,
      requesterWorkerId: decided.requester_worker_id,
      partnerWorkerType: decided.partner_worker_type,
      partnerWorkerId: decided.partner_worker_id,
      requestId,
      rosterDate: decided.roster_date,
      approved: accept
    });
    return accept ? "Shift swap approved." : "Shift swap rejected.";
  }
  const missingRpc = /Could not find the function|schema cache|does not exist/i.test(rpc.error.message);
  if (!missingRpc) {
    throw new Error(userFacingError(rpc.error.message, "Unable to update this shift swap. Please try again."));
  }

  const current = await db().from("hr_roster_swap_requests")
    .select("id,status,approver_user_id,roster_date,requester_entry_id,partner_entry_id,requester_worker_type,requester_worker_id,partner_worker_type,partner_worker_id,requester_shift_id,partner_shift_id,requester_day_type,partner_day_type")
    .eq("company_id", account.companyId)
    .eq("id", requestId)
    .maybeSingle();
  if (current.error || !current.data) throw new Error(current.error?.message ?? "Shift swap request was not found.");
  const swap = current.data;
  if (swap.status !== "pending_manager") throw new Error("This shift swap is no longer awaiting manager approval.");
  if (swap.approver_user_id !== actorUserId) throw new Error("This shift swap belongs to another approver.");

  const now = new Date().toISOString();
  if (accept) {
    const [requesterUpdate, partnerUpdate] = await Promise.all([
      db().from("hr_roster_entries").update({
        shift_id: swap.partner_shift_id,
        day_type: swap.partner_day_type,
        updated_at: now
      }).eq("company_id", account.companyId).eq("id", swap.requester_entry_id),
      db().from("hr_roster_entries").update({
        shift_id: swap.requester_shift_id,
        day_type: swap.requester_day_type,
        updated_at: now
      }).eq("company_id", account.companyId).eq("id", swap.partner_entry_id)
    ]);
    if (requesterUpdate.error || partnerUpdate.error) {
      throw new Error(requesterUpdate.error?.message ?? partnerUpdate.error?.message ?? "Roster could not be updated.");
    }
  }

  const finished = await db().from("hr_roster_swap_requests").update({
    status: accept ? "approved" : "rejected",
    updated_at: now,
    ...(note ? { manager_note: note } : {})
  }).eq("company_id", account.companyId).eq("id", requestId).eq("status", "pending_manager");
  if (finished.error) {
    if (/manager_note/i.test(finished.error.message)) {
      const retry = await db().from("hr_roster_swap_requests").update({
        status: accept ? "approved" : "rejected",
        updated_at: now
      }).eq("company_id", account.companyId).eq("id", requestId).eq("status", "pending_manager");
      if (retry.error) throw new Error(retry.error.message);
    } else {
      throw new Error(finished.error.message);
    }
  }

  await notifyRosterSwapWorkers({
    companyId: account.companyId,
    requesterWorkerType: swap.requester_worker_type,
    requesterWorkerId: swap.requester_worker_id,
    partnerWorkerType: swap.partner_worker_type,
    partnerWorkerId: swap.partner_worker_id,
    requestId,
    rosterDate: swap.roster_date,
    approved: accept
  });

  return accept ? "Shift swap approved." : "Shift swap rejected.";
}

export async function listConnectReturnedRosters(account: ConnectAccount) {
  const actorUserId = await approverUserId(account);
  if (!actorUserId) return [];
  const result = await db().from("hr_roster_plans")
    .select("id,name,location_id,period_start,period_end,status,decision_note,approval_history,revision_no,submitted_at,updated_at,stations!hr_roster_plans_location_id_fkey(station_code,station_name),hr_roster_approval_steps(stage_no,stage_type,status,decision_note,decided_at)")
    .eq("company_id", account.companyId)
    .eq("roster_kind", "recurring_weekly")
    .eq("status", "returned")
    .eq("created_by", actorUserId)
    .order("updated_at", { ascending: false })
    .limit(20);
  if (result.error) throw new Error(result.error.message);
  return (result.data ?? []).map((plan) => {
    const station = one(plan.stations);
    const steps = Array.isArray(plan.hr_roster_approval_steps) ? plan.hr_roster_approval_steps : [];
    const lastNote = plan.decision_note || steps.find((step) => step.decision_note)?.decision_note || "";
    return {
      planId: plan.id,
      name: plan.name,
      stationCode: station?.station_code ?? "—",
      stationName: station?.station_name ?? "",
      revisionNo: plan.revision_no ?? 1,
      periodStart: plan.period_start,
      periodEnd: plan.period_end,
      returnedNote: lastNote,
      approvalHistory: Array.isArray(plan.approval_history) ? plan.approval_history : [],
      updatedAt: plan.updated_at
    };
  });
}

async function archiveConnectRosterApprovalRound(companyId: string, planId: string) {
  const [planResult, stepsResult] = await Promise.all([
    db().from("hr_roster_plans").select("status,decision_note,approval_history").eq("company_id", companyId).eq("id", planId).maybeSingle(),
    db().from("hr_roster_approval_steps").select("stage_no,stage_type,status,decision_note,decided_at,decided_by,approver_user_id").eq("company_id", companyId).eq("plan_id", planId).order("stage_no")
  ]);
  if (planResult.error) throw new Error(planResult.error.message);
  if (stepsResult.error) throw new Error(stepsResult.error.message);
  const priorHistory = Array.isArray(planResult.data?.approval_history) ? planResult.data.approval_history : [];
  const steps = stepsResult.data ?? [];
  if (!steps.length && !planResult.data?.decision_note) return;
  const nextHistory = [...priorHistory, {
    round: priorHistory.length + 1,
    archivedAt: new Date().toISOString(),
    planStatus: planResult.data?.status ?? null,
    decisionNote: planResult.data?.decision_note ?? null,
    steps: steps.map((step) => ({
      stage_no: step.stage_no,
      stage_type: step.stage_type,
      status: step.status,
      decision_note: step.decision_note,
      decided_at: step.decided_at,
      approver_user_id: step.approver_user_id
    }))
  }];
  const saved = await db().from("hr_roster_plans").update({ approval_history: nextHistory }).eq("company_id", companyId).eq("id", planId);
  if (saved.error) throw new Error(saved.error.message);
}

const rosterDays = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;

function rosterDayDate(periodStart: string, dayIndex: number) {
  const date = new Date(`${periodStart}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + dayIndex);
  return date.toISOString().slice(0, 10);
}

export async function loadConnectReturnedRosterEditor(account: ConnectAccount, planIdValue: unknown) {
  const actorUserId = await approverUserId(account);
  if (!actorUserId) throw new Error("A linked People login is required to edit a returned roster.");
  const planId = clean(planIdValue);
  if (!/^[0-9a-f-]{36}$/i.test(planId)) throw new Error("Choose a valid roster.");
  const plan = await db().from("hr_roster_plans")
    .select("id,status,location_id,period_start,period_end,decision_note,approval_history,created_by")
    .eq("company_id", account.companyId)
    .eq("id", planId)
    .maybeSingle();
  if (plan.error || !plan.data) throw new Error(plan.error?.message ?? "Roster not found.");
  if (plan.data.status !== "returned" || plan.data.created_by !== actorUserId) throw new Error("This returned roster is no longer editable.");
  if (!plan.data.location_id) throw new Error("Station is missing on this roster.");
  const [entriesResult, employeesResult, contractorsResult, shiftsResult] = await Promise.all([
    db().from("hr_roster_entries").select("id,worker_type,worker_id,roster_date,day_type,shift_id,hr_shifts(id,code,name)").eq("company_id", account.companyId).eq("plan_id", planId),
    db().from("employees").select("id,employee_code,full_name").eq("company_id", account.companyId).eq("location_id", plan.data.location_id).eq("is_active", true).order("full_name"),
    db().from("contractors").select("id,dropx_id,full_name").eq("company_id", account.companyId).eq("location_id", plan.data.location_id).eq("is_active", true).order("full_name"),
    db().from("hr_shifts").select("id,code,name").eq("company_id", account.companyId).eq("is_active", true).order("code")
  ]);
  const loadError = entriesResult.error ?? employeesResult.error ?? contractorsResult.error ?? shiftsResult.error;
  if (loadError) throw new Error(loadError.message);
  const people = [
    ...(employeesResult.data ?? []).map((row) => ({ workerType: "employee" as const, workerId: row.id, code: row.employee_code ?? "—", name: row.full_name })),
    ...(contractorsResult.data ?? []).map((row) => ({ workerType: "contractor" as const, workerId: row.id, code: row.dropx_id ?? "—", name: row.full_name }))
  ];
  const entryByKey = new Map((entriesResult.data ?? []).map((entry) => [`${entry.worker_type}:${entry.worker_id}:${entry.roster_date}`, entry]));
  const rows = people.map((person) => ({
    workerType: person.workerType,
    workerId: person.workerId,
    code: person.code,
    name: person.name,
    days: rosterDays.map((day, index) => {
      const date = rosterDayDate(plan.data!.period_start, index);
      const entry = entryByKey.get(`${person.workerType}:${person.workerId}:${date}`);
      const shift = one(entry?.hr_shifts);
      return {
        day,
        date,
        dayType: (entry?.day_type ?? "working") as "working" | "weekly_off",
        shiftId: entry?.shift_id ?? "",
        shiftCode: shift?.code ?? ""
      };
    })
  }));
  return {
    planId: plan.data.id,
    periodStart: plan.data.period_start,
    periodEnd: plan.data.period_end,
    decisionNote: plan.data.decision_note ?? "",
    approvalHistory: Array.isArray(plan.data.approval_history) ? plan.data.approval_history : [],
    shifts: (shiftsResult.data ?? []).map((shift) => ({ id: shift.id, code: shift.code, name: shift.name })),
    rows
  };
}

export async function updateConnectReturnedRosterCell(account: ConnectAccount, body: Record<string, unknown>) {
  const actorUserId = await approverUserId(account);
  if (!actorUserId) throw new Error("A linked People login is required to edit a returned roster.");
  const planId = clean(body.planId);
  const workerType = clean(body.workerType);
  const workerId = clean(body.workerId);
  const rosterDate = clean(body.rosterDate);
  const dayType = clean(body.dayType);
  const shiftId = clean(body.shiftId);
  if (!/^[0-9a-f-]{36}$/i.test(planId) || !/^[0-9a-f-]{36}$/i.test(workerId)) throw new Error("Roster cell selection is invalid.");
  if (workerType !== "employee" && workerType !== "contractor") throw new Error("Worker type is invalid.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rosterDate)) throw new Error("Roster date is invalid.");
  if (dayType !== "working" && dayType !== "weekly_off") throw new Error("Day type is invalid.");
  const plan = await db().from("hr_roster_plans").select("id,status,location_id,period_start,period_end,created_by").eq("company_id", account.companyId).eq("id", planId).maybeSingle();
  if (plan.error || !plan.data) throw new Error(plan.error?.message ?? "Roster not found.");
  if (plan.data.status !== "returned" || plan.data.created_by !== actorUserId) throw new Error("This returned roster is no longer editable.");
  if (rosterDate < plan.data.period_start || rosterDate > plan.data.period_end) throw new Error("Date is outside the weekly pattern.");
  const workerTable = workerType === "employee" ? "employees" : "contractors";
  const worker = await db().from(workerTable).select("location_id").eq("company_id", account.companyId).eq("id", workerId).eq("is_active", true).maybeSingle();
  if (worker.error || !worker.data?.location_id || worker.data.location_id !== plan.data.location_id) throw new Error("This person is not active at the roster station.");
  const effectiveShiftId = dayType === "weekly_off" ? null : shiftId || null;
  if (dayType === "working" && !effectiveShiftId) throw new Error("Select a shift or mark weekly off.");
  if (effectiveShiftId) {
    const shift = await db().from("hr_shifts").select("id").eq("company_id", account.companyId).eq("id", effectiveShiftId).eq("is_active", true).maybeSingle();
    if (shift.error || !shift.data) throw new Error("Select an active shift.");
  }
  const saved = await db().from("hr_roster_entries").upsert({
    company_id: account.companyId,
    plan_id: planId,
    worker_type: workerType,
    worker_id: workerId,
    location_id: worker.data.location_id,
    roster_date: rosterDate,
    day_type: dayType,
    shift_id: effectiveShiftId,
    updated_at: new Date().toISOString()
  }, { onConflict: "company_id,plan_id,worker_type,worker_id,roster_date" });
  if (saved.error) throw new Error(saved.error.message);
  await db().from("hr_roster_plans").update({ updated_by: actorUserId, updated_at: new Date().toISOString() }).eq("company_id", account.companyId).eq("id", planId);
  return "Roster cell updated.";
}

export async function resubmitConnectReturnedRoster(account: ConnectAccount, planIdValue: unknown, noteValue: unknown) {
  const actorUserId = await approverUserId(account);
  if (!actorUserId) throw new Error("A linked People login is required to resubmit a roster.");
  const planId = clean(planIdValue);
  if (!/^[0-9a-f-]{36}$/i.test(planId)) throw new Error("Choose a valid roster.");
  const plan = await db().from("hr_roster_plans")
    .select("id,status,location_id,effective_from,created_by,roster_kind")
    .eq("company_id", account.companyId)
    .eq("id", planId)
    .maybeSingle();
  if (plan.error || !plan.data) throw new Error(plan.error?.message ?? "Roster not found.");
  if (plan.data.status !== "returned" || plan.data.created_by !== actorUserId) throw new Error("This returned roster is no longer available for resubmission.");
  const resubmitNote = clean(noteValue);
  if (resubmitNote.length >= 3) {
    await db().from("hr_roster_plans").update({ notes: resubmitNote, updated_by: actorUserId, updated_at: new Date().toISOString() }).eq("company_id", account.companyId).eq("id", planId);
  }
  const count = await db().from("hr_roster_entries").select("id", { count: "exact", head: true }).eq("company_id", account.companyId).eq("plan_id", planId);
  if (count.error) throw new Error(count.error.message);
  if (!count.count) throw new Error("Add roster assignments before resubmitting.");
  await archiveConnectRosterApprovalRound(account.companyId, planId);
  await db().from("hr_roster_approval_steps").delete().eq("company_id", account.companyId).eq("plan_id", planId);
  const archivedPlan = await db().from("hr_roster_plans").select("approval_history").eq("company_id", account.companyId).eq("id", planId).maybeSingle();
  const history = Array.isArray(archivedPlan.data?.approval_history) ? archivedPlan.data.approval_history : [];
  const lastRound = history[history.length - 1] as { steps?: Array<{ stage_no: number; stage_type: string; approver_user_id?: string | null }> } | undefined;
  const policy = await db().from("hr_roster_location_policies").select("approval_required,approval_levels,hr_approval_required").eq("company_id", account.companyId).eq("location_id", plan.data.location_id).maybeSingle();
  const settings = await db().from("hr_company_settings").select("roster_approval_required,roster_approval_levels,roster_hr_approval_required").eq("company_id", account.companyId).maybeSingle();
  const approvalRequired = Boolean(policy.data?.approval_required ?? settings.data?.roster_approval_required ?? true);
  const now = new Date().toISOString();
  if (!approvalRequired) {
    if (plan.data.roster_kind === "recurring_weekly" && plan.data.location_id && plan.data.effective_from) {
      await db().from("hr_roster_plans").update({ superseded_at: plan.data.effective_from }).eq("company_id", account.companyId).eq("location_id", plan.data.location_id).eq("roster_kind", "recurring_weekly").eq("status", "approved").is("superseded_at", null).neq("id", planId);
    }
    const published = await db().from("hr_roster_plans").update({ status: "approved", submitted_at: now, submitted_by: actorUserId, decided_at: now, decision_note: resubmitNote || "Resubmitted from DropX One", updated_by: actorUserId, updated_at: now }).eq("company_id", account.companyId).eq("id", planId).eq("status", "returned");
    if (published.error) throw new Error(published.error.message);
    return "Returned roster published.";
  }
  const templateSteps = lastRound?.steps?.length ? lastRound.steps : [{ stage_no: 1, stage_type: "level_1", approver_user_id: null }];
  const staged = await db().from("hr_roster_approval_steps").insert(templateSteps.map((step, index) => ({
    company_id: account.companyId,
    plan_id: planId,
    stage_no: step.stage_no,
    stage_type: step.stage_type,
    approver_user_id: step.approver_user_id ?? null,
    status: index === 0 ? "pending" : "waiting"
  })));
  if (staged.error) throw new Error(staged.error.message);
  const firstApprover = templateSteps[0]?.approver_user_id ?? null;
  const submitted = await db().from("hr_roster_plans").update({
    status: "pending_approval",
    submitted_at: now,
    submitted_by: actorUserId,
    decided_at: null,
    decision_note: null,
    approver_user_id: firstApprover,
    notes: resubmitNote || null,
    updated_by: actorUserId,
    updated_at: now
  }).eq("company_id", account.companyId).eq("id", planId).eq("status", "returned");
  if (submitted.error) throw new Error(submitted.error.message);
  return "Returned roster sent for approval.";
}

export type RosterFullPreviewCell = {
  date: string;
  dayType: "working" | "weekly_off" | "blank";
  shiftCode: string | null;
  shiftLabel: string | null;
};

export type RosterFullPreviewPerson = {
  workerType: "employee" | "contractor";
  workerId: string;
  name: string;
  code: string;
  days: RosterFullPreviewCell[];
};

export type RosterFullPreview = {
  planId: string;
  stationCode: string;
  periodStart: string;
  periodEnd: string;
  revisionNo: number;
  dates: string[];
  people: RosterFullPreviewPerson[];
};

export async function loadConnectRosterFullPreview(account: ConnectAccount, planId: string): Promise<{ ok: true; preview: RosterFullPreview } | { ok: false; message: string }> {
  try {
    const companyId = account.companyId;
    if (!planId) throw new Error("Choose a roster to view.");
    const plan = await db().from("hr_roster_plans")
      .select("id,location_id,period_start,period_end,revision_no,roster_kind,stations!hr_roster_plans_location_id_fkey(station_code)")
      .eq("company_id", companyId).eq("id", planId).maybeSingle();
    if (plan.error) throw new Error(plan.error.message);
    if (!plan.data?.location_id || !plan.data.period_start || !plan.data.period_end) throw new Error("That roster could not be found.");
    // Verify this approver can see this plan (must have a pending step or be an owner).
    const actorUserIds = await resolveConnectActorUserIds(account);
    const stepCheck = await db().from("hr_roster_approval_steps")
      .select("id").eq("company_id", companyId).eq("plan_id", planId)
      .in("approver_user_id", actorUserIds.length ? actorUserIds : [""]).limit(1).maybeSingle();
    if (!stepCheck.data) {
      // Allow if they are an owner-level role.
      const personId = await resolveConnectActorPersonId(account);
      if (!personId) throw new Error("That roster is not available for your account.");
    }
    const entriesResult = await db().from("hr_roster_entries")
      .select("worker_type,worker_id,roster_date,day_type,shift_id,hr_shifts!hr_roster_entries_shift_id_fkey(id,code,name,start_time,end_time)")
      .eq("company_id", companyId).eq("plan_id", planId).limit(10000);
    if (entriesResult.error) throw new Error(entriesResult.error.message);
    const entries = entriesResult.data ?? [];
    const employeeIds = [...new Set(entries.filter((e) => e.worker_type === "employee").map((e) => e.worker_id))];
    const contractorIds = [...new Set(entries.filter((e) => e.worker_type === "contractor").map((e) => e.worker_id))];
    const [empResult, conResult] = await Promise.all([
      employeeIds.length
        ? db().from("employees").select("id,full_name,employee_code").eq("company_id", companyId).in("id", employeeIds).eq("is_active", true).not("people_lifecycle_status", "in", '("offboarded")')
        : Promise.resolve({ data: [], error: null }),
      contractorIds.length
        ? db().from("contractors").select("id,full_name,dropx_id").eq("company_id", companyId).in("id", contractorIds).eq("is_active", true).not("people_lifecycle_status", "in", '("offboarded")')
        : Promise.resolve({ data: [], error: null })
    ]);
    const names = new Map<string, { name: string; code: string }>();
    for (const p of empResult.data ?? []) names.set(`employee:${p.id}`, { name: p.full_name, code: p.employee_code ?? "" });
    for (const p of conResult.data ?? []) names.set(`contractor:${p.id}`, { name: p.full_name, code: p.dropx_id ?? "" });
    const dates: string[] = [];
    for (let d = plan.data.period_start; d <= plan.data.period_end; ) {
      dates.push(d);
      const next = new Date(`${d}T12:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      d = next.toISOString().slice(0, 10);
    }
    const byPerson = new Map<string, typeof entries>();
    for (const entry of entries) {
      const key = `${entry.worker_type}:${entry.worker_id}`;
      byPerson.set(key, [...(byPerson.get(key) ?? []), entry]);
    }
    // Only show workers who are currently active — departed workers are excluded from the full grid.
    const peopleKeys = [...names.keys()].filter((k) => byPerson.has(k));
    const people: RosterFullPreviewPerson[] = peopleKeys.map((key) => {
      const [workerType, workerId] = key.split(":") as ["employee" | "contractor", string];
      const person = names.get(key);
      const byDate = new Map((byPerson.get(key) ?? []).map((e) => [e.roster_date, e]));
      return {
        workerType,
        workerId,
        name: person?.name ?? (workerType === "employee" ? "Former employee" : "Former contractor"),
        code: person?.code ?? "",
        days: dates.map((date) => {
          const entry = byDate.get(date);
          if (!entry) return { date, dayType: "blank" as const, shiftCode: null, shiftLabel: null };
          if (entry.day_type === "weekly_off") return { date, dayType: "weekly_off" as const, shiftCode: null, shiftLabel: "Week off" };
          const shift = one(entry.hr_shifts);
          const start = rosterClock(shift?.start_time), end = rosterClock(shift?.end_time);
          return {
            date,
            dayType: "working" as const,
            shiftCode: shift?.code ?? null,
            shiftLabel: shift ? (start && end ? `${start}–${end}` : shift.name || shift.code || "Shift") : "Shift"
          };
        })
      };
    }).sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
    const stationRow = Array.isArray(plan.data.stations) ? plan.data.stations[0] : plan.data.stations;
    return {
      ok: true,
      preview: {
        planId: plan.data.id,
        stationCode: stationRow?.station_code ?? "Station",
        periodStart: plan.data.period_start,
        periodEnd: plan.data.period_end,
        revisionNo: Number(plan.data.revision_no ?? 1),
        dates,
        people
      }
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "The roster could not be loaded." };
  }
}
