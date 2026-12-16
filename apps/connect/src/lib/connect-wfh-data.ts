import "server-only";
import { loadTimeOffAttachments, type TimeOffAttachmentFields } from "./connect-time-off-attachments";

import { isManagingPartnerDesignation } from "./approval-designation-labels";
import { adoptPendingStepForHigherManager } from "./connect-approver-identity";
import { resolveConfiguredApprovalWorkflow } from "./configured-approval-routing";
import type { ConnectAccount } from "./connect-auth";
import {
  connectWorkforceMatches,
  loadConnectAccessibleWorkforceIds,
  loadConnectAttendanceApproveScope
} from "./connect-people-attendance-access";
import { loadConnectWfhPolicies, resolveConnectWfhAccess, type ConnectWfhPolicy } from "./connect-wfh-access";
import { notifyApproverMobile } from "./approver-mobile-notifications";
import { supabaseAdmin } from "./supabase-admin";
import { approvalJourneySummary, loadApprovalJourneySteps } from "./connect-approval-journey";
import { loadConnectApprovalLocations } from "./connect-approval-location";

export type WfhWorkerType = "employee" | "contractor";

function db() {
  if (!supabaseAdmin) throw new Error("Database configuration is unavailable.");
  return supabaseAdmin;
}

function indiaToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function daysBetween(fromDate: string, toDate: string) {
  return Math.floor((Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86_400_000) + 1;
}

function datesInRange(fromDate: string, toDate: string) {
  const values: string[] = [];
  for (let current = Date.parse(`${fromDate}T00:00:00Z`), end = Date.parse(`${toDate}T00:00:00Z`); current <= end; current += 86_400_000) {
    values.push(new Date(current).toISOString().slice(0, 10));
  }
  return values;
}

async function activeWorkforceContext(companyId: string, workerId: string, workerType: WfhWorkerType) {
  const today = indiaToday();
  const workerColumn = workerType === "employee" ? "employee_id" : "contractor_id";
  const engagementResult = await db().from("hr_engagements").select("id,person_id,status")
    .eq("company_id", companyId).eq("worker_type", workerType).eq(workerColumn, workerId).maybeSingle();
  if (engagementResult.error || !engagementResult.data || engagementResult.data.status !== "active") {
    throw new Error(engagementResult.error?.message ?? "Your active People engagement is not configured.");
  }
  const assignmentResult = await db().from("hr_work_assignments")
    .select("id,business_line,position_title,location_id,designation_id,is_top_level,effective_from,effective_to")
    .eq("company_id", companyId).eq("engagement_id", engagementResult.data.id).eq("is_primary", true)
    .lte("effective_from", today).or(`effective_to.is.null,effective_to.gte.${today}`)
    .order("effective_from", { ascending: false }).limit(1).maybeSingle();
  if (assignmentResult.error || !assignmentResult.data) {
    throw new Error(assignmentResult.error?.message ?? "Your active work assignment is not configured.");
  }
  return { today, engagement: engagementResult.data, assignment: assignmentResult.data };
}

async function workerIdentity(companyId: string, workerId: string, workerType: WfhWorkerType) {
  if (workerType === "employee") {
    const result = await db().from("employees")
      .select("full_name,employee_code,designation_id")
      .eq("company_id", companyId).eq("id", workerId).maybeSingle();
    if (result.error || !result.data) throw new Error(result.error?.message ?? "Employee profile was not found.");
    return {
      workerName: String(result.data.full_name ?? "Worker"),
      workerCode: String(result.data.employee_code ?? ""),
      designationId: result.data.designation_id as string | null
    };
  }
  const result = await db().from("contractors")
    .select("full_name,dropx_id,designation")
    .eq("company_id", companyId).eq("id", workerId).maybeSingle();
  if (result.error || !result.data) throw new Error(result.error?.message ?? "Contractor profile was not found.");
  return {
    workerName: String(result.data.full_name ?? "Worker"),
    workerCode: String(result.data.dropx_id ?? ""),
    designationId: null as string | null
  };
}

async function designationLabel(companyId: string, designationId: string | null) {
  if (!designationId) return null;
  const result = await db().from("designations").select("id,code,name")
    .eq("company_id", companyId).eq("id", designationId).maybeSingle();
  if (result.error) throw new Error(result.error.message);
  if (!result.data) return null;
  return { name: String(result.data.name ?? ""), code: result.data.code ? String(result.data.code) : null };
}

async function nextWfhRequestNo(companyId: string) {
  const prefix = `WFH-${indiaToday().replace(/-/g, "").slice(0, 6)}-`;
  const result = await db().from("hr_wfh_requests")
    .select("request_no")
    .eq("company_id", companyId)
    .like("request_no", `${prefix}%`)
    .order("request_no", { ascending: false })
    .limit(1);
  if (result.error) throw new Error(result.error.message);
  const latest = result.data?.[0]?.request_no as string | undefined;
  const sequence = latest?.startsWith(prefix) ? Number(latest.slice(prefix.length)) : 0;
  const next = Number.isFinite(sequence) ? sequence + 1 : 1;
  return `${prefix}${String(next).padStart(5, "0")}`;
}

export async function assertConnectWfhAccess(companyId: string, workerId: string, workerType: WfhWorkerType) {
  const context = await activeWorkforceContext(companyId, workerId, workerType);
  const designationId = context.assignment.designation_id as string | null;
  const [policies, label] = await Promise.all([
    loadConnectWfhPolicies([companyId]),
    designationLabel(companyId, designationId)
  ]);
  const policy = policies.get(companyId) ?? null;
  const accessRule = resolveConnectWfhAccess({
    policy,
    designationId,
    personId: context.engagement.person_id
  });
  if (!policy || !accessRule) {
    throw new Error("Work from home is not enabled for your designation. Ask the Workforce team to grant access in the WFH policy.");
  }
  return {
    context,
    policy: {
      ...policy,
      max_request_days: accessRule.max_request_days,
      max_monthly_days: accessRule.max_monthly_days,
      max_yearly_days: accessRule.max_yearly_days
    } as ConnectWfhPolicy,
    accessRule,
    designationId,
    designation: label
  };
}

export async function listConnectWfhRequests(companyId: string, workerId: string, workerType: WfhWorkerType) {
  const access = await assertConnectWfhAccess(companyId, workerId, workerType);
  const result = await db().from("hr_wfh_requests")
    .select("id,request_no,start_date,end_date,reason,status,manager_name,manager_note,hr_note,hr_reviewer_name,requested_at,applied_dates,skipped_dates")
    .eq("company_id", companyId)
    .eq("profile_type", workerType)
    .eq("profile_id", workerId)
    .order("requested_at", { ascending: false })
    .limit(50);
  if (result.error) throw new Error(result.error.message);
  const requestIds = (result.data ?? []).map((row) => row.id);
  const [attachments, journeys] = await Promise.all([
    loadTimeOffAttachments(companyId, "wfh", requestIds),
    loadApprovalJourneySteps(companyId, requestIds, {
      table: "hr_wfh_approval_steps", parentColumn: "request_id", orderColumn: "step_order", labelColumn: "step_name",
      actorColumns: ["approver_user_id"], actorNameColumn: "approver_name", actedAtColumn: "decided_at", noteColumn: "decision_note"
    })
  ]);
  return {
    policy: {
      enabled: access.policy.is_enabled,
      maxRequestDays: access.policy.max_request_days,
      maxMonthlyDays: access.policy.max_monthly_days,
      allowBackdated: access.policy.allow_backdated,
      requiresHrFinalization: access.policy.requires_hr_finalization
    },
    requests: (result.data ?? []).map((request) => ({
      attachment: attachments.get(request.id) ?? null,
      id: request.id,
      requestNo: request.request_no,
      fromDate: request.start_date,
      toDate: request.end_date,
      days: daysBetween(String(request.start_date), String(request.end_date)),
      reason: request.reason,
      status: request.status,
      managerName: request.manager_name,
      managerNote: request.manager_note,
      hrNote: request.hr_note,
      hrReviewerName: request.hr_reviewer_name,
      requestedAt: request.requested_at,
      appliedDates: request.applied_dates ?? [],
      skippedDates: request.skipped_dates ?? [],
      steps: (journeys.get(request.id) ?? []).map((step) => ({
        stepName: step.actorName ? `${step.actorName} · ${step.label}` : step.label,
        status: step.status,
        note: step.note
      }))
    })),
    summary: {
      pending: (result.data ?? []).filter((item) => ["pending_manager", "pending_hr"].includes(String(item.status))).length
    }
  };
}

export async function createConnectWfhRequest(input: {
  requestId: string;
  attachment?: TimeOffAttachmentFields;
  companyId: string;
  workerId: string;
  workerType: WfhWorkerType;
  fromDate: string;
  toDate: string;
  reason: string;
}) {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 1000) throw new Error("Enter a valid reason between 3 and 1,000 characters.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(input.toDate)) {
    throw new Error("Select the WFH dates.");
  }
  if (input.toDate < input.fromDate) throw new Error("The end date cannot be before the start date.");
  const days = daysBetween(input.fromDate, input.toDate);
  const access = await assertConnectWfhAccess(input.companyId, input.workerId, input.workerType);
  if (days > access.policy.max_request_days) {
    throw new Error(`A WFH request can cover at most ${access.policy.max_request_days} day(s).`);
  }
  const today = access.context.today;
  if (!access.policy.allow_backdated && input.fromDate < today) {
    throw new Error("Backdated WFH requests are not allowed.");
  }

  if (access.policy.max_monthly_days !== null) {
    const firstMonth = `${input.fromDate.slice(0, 7)}-01`;
    const lastMonthEnd = new Date(Date.UTC(Number(input.toDate.slice(0, 4)), Number(input.toDate.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const existing = await db().from("hr_wfh_requests")
      .select("start_date,end_date")
      .eq("company_id", input.companyId)
      .eq("profile_type", input.workerType)
      .eq("profile_id", input.workerId)
      .in("status", ["pending_manager", "pending_hr", "approved"])
      .lte("start_date", lastMonthEnd)
      .gte("end_date", firstMonth);
    if (existing.error) throw new Error(existing.error.message);
    const daysByMonth = new Map<string, Set<string>>();
    for (const row of existing.data ?? []) for (const day of datesInRange(String(row.start_date), String(row.end_date))) {
      const month = day.slice(0, 7);
      if (!daysByMonth.has(month)) daysByMonth.set(month, new Set());
      daysByMonth.get(month)?.add(day);
    }
    for (const day of datesInRange(input.fromDate, input.toDate)) {
      const month = day.slice(0, 7);
      if (!daysByMonth.has(month)) daysByMonth.set(month, new Set());
      daysByMonth.get(month)?.add(day);
    }
    for (const [month, usedDays] of daysByMonth) if (usedDays.size > access.policy.max_monthly_days) {
      throw new Error(`The WFH limit for ${month} is ${access.policy.max_monthly_days} day(s). Change the dates or ask the Workforce team to update the People WFH master.`);
    }
  }

  const overlap = await db().from("hr_wfh_requests")
    .select("id")
    .eq("company_id", input.companyId)
    .eq("profile_type", input.workerType)
    .eq("profile_id", input.workerId)
    .in("status", ["pending_manager", "pending_hr", "approved"])
    .lte("start_date", input.toDate)
    .gte("end_date", input.fromDate)
    .limit(1);
  if (overlap.error) throw new Error(overlap.error.message);
  if (overlap.data?.length) throw new Error("A pending or approved WFH request already overlaps these dates.");

  const identity = await workerIdentity(input.companyId, input.workerId, input.workerType);
  const designationId = access.designationId ?? identity.designationId;
  const requesterLink = await db().from("hr_user_person_links").select("user_id,status")
    .eq("company_id", input.companyId).eq("person_id", access.context.engagement.person_id).maybeSingle();
  if (requesterLink.error) throw new Error(requesterLink.error.message);
  const requesterUserId = requesterLink.data?.status === "active" ? requesterLink.data.user_id : null;

  let steps: Array<{
    step_name: string;
    approver_user_id: string;
    approver_person_id: string;
    approver_name: string;
    route_id: string | null;
    resolved_via: string;
    original_approver_person_id: string | null;
    fallback_reason: string | null;
  }> = [];
  let routeName = "Reporting manager";
  const skipManagerChain = Boolean(access.context.assignment.is_top_level)
    || isManagingPartnerDesignation(access.designation);

  if (!skipManagerChain) {
    // maxLevel: 2 — WFH never uses a level-3/HR-final step from this resolver; HR
    // involvement for WFH is handled separately via the pending_hr status +
    // decideConnectWfhHrApproval + hr_finalize_wfh_request. allowMissingApprovers
    // degrades gracefully to that legacy pending_hr hand-off instead of hard-failing
    // when no route is configured for this designation — matching how business
    // trip/expense already behave.
    const configured = await resolveConfiguredApprovalWorkflow({
      companyId: input.companyId,
      workflowCode: "work_from_home",
      workerId: input.workerId,
      workerType: input.workerType,
      asOf: today,
      maxLevel: 2,
      allowMissingApprovers: true
    });
    if (configured?.steps.length) {
      routeName = configured.routeName;
      steps = configured.steps.map((step) => ({
        step_name: step.step_name,
        approver_user_id: step.approver_user_id,
        approver_person_id: step.approver_person_id,
        approver_name: step.approver_name,
        route_id: step.route_id,
        resolved_via: step.resolved_via,
        original_approver_person_id: step.original_approver_person_id,
        fallback_reason: step.fallback_reason
      }));
    } else {
      // No configured route for this designation — fall back to the immediate reporting
      // manager so the request goes through approval instead of jumping straight to HR.
      const rel = await db().from("hr_reporting_relationships")
        .select("manager_assignment_id")
        .eq("company_id", input.companyId)
        .eq("subject_assignment_id", access.context.assignment.id)
        .eq("relationship_type", "solid_line")
        .eq("is_primary", true)
        .lte("effective_from", today)
        .or(`effective_to.is.null,effective_to.gte.${today}`)
        .order("effective_from", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!rel.error && rel.data) {
        const mgr = await db().from("hr_work_assignments")
          .select("id,position_title,engagement_id")
          .eq("company_id", input.companyId)
          .eq("id", rel.data.manager_assignment_id)
          .maybeSingle();
        const eng = mgr.data ? await db().from("hr_engagements")
          .select("id,person_id,status")
          .eq("company_id", input.companyId)
          .eq("id", mgr.data.engagement_id)
          .eq("status", "active")
          .maybeSingle() : null;
        const person = eng?.data ? await db().from("hr_people")
          .select("display_name,status")
          .eq("company_id", input.companyId)
          .eq("id", eng.data.person_id)
          .maybeSingle() : null;
        const link = person?.data?.status === "active" ? await db().from("hr_user_person_links")
          .select("user_id,status")
          .eq("company_id", input.companyId)
          .eq("person_id", eng!.data!.person_id)
          .maybeSingle() : null;
        if (link?.data?.status === "active" && link.data.user_id) {
          // route_id is uuid | null on hr_wfh_approval_steps — an empty string
          // fails insert with "invalid input syntax for type uuid" and DropX One
          // surfaces that as the generic "Unable to submit work from home."
          routeName = "Reporting manager (WFH)";
          steps = [{
            step_name: "Reporting manager approval",
            approver_user_id: link.data.user_id,
            approver_person_id: eng!.data!.person_id,
            approver_name: String(person!.data!.display_name ?? ""),
            route_id: null,
            resolved_via: "fallback" as const,
            original_approver_person_id: null,
            fallback_reason: "No work_from_home approval route configured for this designation"
          }];
        }
      }
    }
  } else {
    routeName = "Managing partner / top-level";
  }

  const requestNo = await nextWfhRequestNo(input.companyId);
  const first = steps[0] ?? null;
  const status = first ? "pending_manager" : "pending_hr";
  const insertResult = await db().from("hr_wfh_requests").insert({
    id: input.requestId,
    ...input.attachment,
    company_id: input.companyId,
    request_no: requestNo,
    profile_type: input.workerType,
    profile_id: input.workerId,
    person_id: access.context.engagement.person_id,
    assignment_id: access.context.assignment.id,
    designation_id: designationId,
    location_id: access.context.assignment.location_id,
    worker_code: identity.workerCode || null,
    worker_name: identity.workerName,
    start_date: input.fromDate,
    end_date: input.toDate,
    reason,
    access_rule_source: access.accessRule.source,
    max_request_days_snapshot: access.accessRule.max_request_days,
    max_monthly_days_snapshot: access.accessRule.max_monthly_days,
    max_yearly_days_snapshot: access.accessRule.max_yearly_days,
    status,
    requested_by: requesterUserId,
    manager_user_id: first?.approver_user_id ?? null,
    manager_person_id: first?.approver_person_id ?? null,
    manager_name: first?.approver_name ?? null,
    // WFH is not affected by the "requires HR precheck and finalizes" reorder (that's
    // scoped to attendance regularization only) — the manager-chain here never
    // includes its own HR step, so this always stays false and the request follows
    // the existing pending_manager -> pending_hr -> hr_finalize_wfh_request path.
    route_includes_hr_step: false
  }).select("id").single();
  if (insertResult.error) throw new Error(insertResult.error.message);
  const requestId = insertResult.data.id as string;

  if (steps.length) {
    const stepRows = steps.map((step, index) => ({
      company_id: input.companyId,
      request_id: requestId,
      step_order: index + 1,
      step_name: step.step_name,
      approver_user_id: step.approver_user_id,
      approver_person_id: step.approver_person_id,
      approver_name: step.approver_name,
      route_id: step.route_id,
      resolved_via: step.resolved_via,
      original_approver_person_id: step.original_approver_person_id,
      fallback_reason: step.fallback_reason,
      status: index === 0 ? "pending" : "queued"
    }));
    const stepsResult = await db().from("hr_wfh_approval_steps").insert(stepRows);
    if (stepsResult.error) {
      await db().from("hr_wfh_requests").delete().eq("id", requestId);
      throw new Error(stepsResult.error.message);
    }
    const firstApprover = stepRows[0]?.approver_user_id;
    if (firstApprover) {
      await notifyApproverMobile({
        companyId: input.companyId,
        recipientUserId: firstApprover,
        eventCode: "WFH_APPROVAL_REQUIRED",
        title: "WFH needs approval",
        body: `${identity.workerName || "Team member"} requested WFH (${input.fromDate} – ${input.toDate}). Open Approval Inbox.`,
        route: "approvals",
        sourceKey: requestId,
        data: { wfhRequestId: requestId }
      });
    }
  }

  return {
    requestId,
    requestNo,
    status,
    notice: status === "pending_hr"
      ? "WFH request submitted for Workforce finalization."
      : `WFH request submitted through ${routeName}. Your manager will review it next.`
  };
}

export async function cancelConnectWfhRequest(input: {
  companyId: string;
  workerId: string;
  workerType: WfhWorkerType;
  requestId: string;
}) {
  if (!/^[0-9a-f-]{36}$/i.test(input.requestId)) throw new Error("WFH request is invalid.");
  await assertConnectWfhAccess(input.companyId, input.workerId, input.workerType);
  const existing = await db().from("hr_wfh_requests")
    .select("id,status")
    .eq("company_id", input.companyId)
    .eq("id", input.requestId)
    .eq("profile_type", input.workerType)
    .eq("profile_id", input.workerId)
    .maybeSingle();
  if (existing.error) throw new Error(existing.error.message);
  if (!existing.data) throw new Error("WFH request was not found.");
  if (!["pending_manager", "returned"].includes(String(existing.data.status))) {
    throw new Error("Only pending or returned WFH requests can be withdrawn.");
  }
  const update = await db().from("hr_wfh_requests")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", input.requestId);
  if (update.error) throw new Error(update.error.message);
  await db().from("hr_wfh_approval_steps")
    .update({ status: "skipped", updated_at: new Date().toISOString() })
    .eq("request_id", input.requestId)
    .in("status", ["pending", "queued"]);
  return { notice: "WFH request withdrawn." };
}

export async function listConnectWfhApprovals(input: {
  companyId: string;
  approverUserId?: string;
  approverUserIds?: string[];
  matchesReportee: (profileType: string, profileId: string | null) => boolean;
}) {
  const approverIds = [...new Set([
    ...(input.approverUserIds ?? []),
    ...(input.approverUserId ? [input.approverUserId] : [])
  ].filter(Boolean))];
  if (!approverIds.length) return [];
  const stepResult = await db().from("hr_wfh_approval_steps")
    .select("id,request_id,step_order,step_name,status")
    .eq("company_id", input.companyId)
    .in("approver_user_id", approverIds)
    .eq("status", "pending")
    .order("created_at");
  if (stepResult.error) {
    if (/does not exist|schema cache/i.test(stepResult.error.message)) return [];
    throw new Error(stepResult.error.message);
  }
  const steps = stepResult.data ?? [];
  if (!steps.length) return [];
  const requestResult = await db().from("hr_wfh_requests")
    .select("id,request_no,profile_type,profile_id,worker_code,worker_name,start_date,end_date,reason,status,requested_at")
    .eq("company_id", input.companyId)
    .eq("status", "pending_manager")
    .in("id", steps.map((step) => step.request_id));
  if (requestResult.error) throw new Error(requestResult.error.message);
  const stepByRequest = new Map(steps.map((step) => [step.request_id, step]));
  const rows = (requestResult.data ?? []).flatMap((request) => {
    if (!input.matchesReportee(String(request.profile_type), request.profile_id as string | null)) return [];
    const step = stepByRequest.get(request.id);
    if (!step) return [];
    return [{
      id: step.id,
      requestId: request.id,
      requestNo: request.request_no,
      stepName: step.step_name,
      stepOrder: step.step_order,
      startDate: request.start_date,
      endDate: request.end_date,
      days: daysBetween(String(request.start_date), String(request.end_date)),
      reason: request.reason,
      requesterName: request.worker_name,
      requesterCode: request.worker_code ?? "",
      profileType: String(request.profile_type),
      profileId: String(request.profile_id ?? ""),
      requestedAt: request.requested_at
    }];
  });
  const [locations, journeys, attachments] = await Promise.all([
    loadConnectApprovalLocations(input.companyId, rows.map((row) => ({ profileType: row.profileType, profileId: row.profileId }))),
    loadApprovalJourneySteps(input.companyId, rows.map((row) => row.requestId), {
      table: "hr_wfh_approval_steps", parentColumn: "request_id", orderColumn: "step_order", labelColumn: "step_name",
      actorColumns: ["approver_user_id"], actorNameColumn: "approver_name", actedAtColumn: "decided_at", noteColumn: "decision_note"
    }),
    loadTimeOffAttachments(input.companyId,"wfh",rows.map(row=>row.requestId))
  ]);
  return rows.map((row) => {
    const location = locations.get(`${row.profileType}:${row.profileId}`);
    const { profileId: _profileId, ...rest } = row;
    return {
      ...rest,
      stationCode: location?.stationCode ?? "",
      stationName: location?.stationName ?? "",
      attachment: attachments.get(row.requestId) ?? null,
      journey: approvalJourneySummary(row.requestedAt, row.requesterName, row.stepName, journeys.get(row.requestId) ?? [])
    };
  });
}

export async function decideConnectWfhApproval(input: {
  companyId: string;
  approverUserId: string;
  requestId: string;
  decision: "approved" | "rejected" | "returned";
  note?: string;
}) {
  if (input.decision === "returned" && (input.note ?? "").trim().length < 3) {
    throw new Error("Add a short note explaining why the request is being returned.");
  }
  await adoptPendingStepForHigherManager({
    companyId: input.companyId,
    actorUserId: input.approverUserId,
    table: "hr_wfh_approval_steps",
    parentColumn: "request_id",
    parentId: input.requestId
  });
  const result = await db().rpc("hr_decide_wfh_manager", {
    p_company_id: input.companyId,
    p_request_id: input.requestId,
    p_actor_user_id: input.approverUserId,
    p_decision: input.decision,
    p_note: input.note ?? null
  });
  if (result.error) throw new Error(result.error.message);
  const status = String(result.data ?? "");
  if (status === "pending_manager") {
    const next = await db().from("hr_wfh_approval_steps")
      .select("approver_user_id,request_id")
      .eq("company_id", input.companyId)
      .eq("request_id", input.requestId)
      .eq("status", "pending")
      .order("step_order")
      .limit(1)
      .maybeSingle();
    if (!next.error && next.data?.approver_user_id) {
      const request = await db().from("hr_wfh_requests")
        .select("worker_name,start_date,end_date")
        .eq("company_id", input.companyId)
        .eq("id", input.requestId)
        .maybeSingle();
      await notifyApproverMobile({
        companyId: input.companyId,
        recipientUserId: next.data.approver_user_id,
        eventCode: "WFH_APPROVAL_REQUIRED",
        title: "WFH needs approval",
        body: `${request.data?.worker_name || "Team member"} requested WFH (${request.data?.start_date ?? ""} – ${request.data?.end_date ?? ""}). Open Approval Inbox.`,
        route: "approvals",
        sourceKey: `${input.requestId}:${next.data.approver_user_id}`,
        data: { wfhRequestId: input.requestId }
      });
    }
  }
  return {
    status,
    notice: status === "pending_hr"
      ? "WFH approved and sent to Workforce for Present · WFH finalization."
      : status === "pending_manager"
        ? "Approved and routed to the next approver."
        : status === "returned"
          ? "WFH request returned to the worker."
          : status === "rejected"
            ? "WFH request rejected."
            : "WFH decision saved."
  };
}

export async function listConnectWfhHrApprovals(
  account: ConnectAccount,
  matchesReportee: (profileType: string, profileId: string | null) => boolean = () => true
) {
  const scope = await loadConnectAttendanceApproveScope(account);
  if (!scope.canFinalize) return [];
  const access = await loadConnectAccessibleWorkforceIds(account, scope);
  if (!access.allowAll && !(access.employeeIds?.size || access.contractorIds?.size)) return [];

  const result = await db().from("hr_wfh_requests")
    .select("id,request_no,profile_type,profile_id,worker_code,worker_name,start_date,end_date,reason,manager_name,manager_note,manager_decided_at,requested_at,status")
    .eq("company_id", account.companyId)
    .eq("status", "pending_hr")
    .order("manager_decided_at");
  if (result.error) {
    if (/does not exist|schema cache/i.test(result.error.message)) return [];
    throw new Error(result.error.message);
  }

  const rows = (result.data ?? []).flatMap((request) => {
    if (!connectWorkforceMatches(access, String(request.profile_type), String(request.profile_id))) return [];
    if (!matchesReportee(String(request.profile_type), request.profile_id as string | null)) return [];
    return [{
      id: request.id,
      requestId: request.id,
      requestNo: request.request_no,
      stepName: "Workforce finalization",
      stepOrder: 0,
      startDate: request.start_date,
      endDate: request.end_date,
      days: daysBetween(String(request.start_date), String(request.end_date)),
      reason: request.reason,
      requesterName: request.worker_name,
      requesterCode: request.worker_code ?? "",
      profileType: String(request.profile_type),
      profileId: String(request.profile_id ?? ""),
      managerName: request.manager_name,
      managerNote: request.manager_note,
      managerDecidedAt: request.manager_decided_at,
      requestedAt: request.requested_at,
      queue: "hr" as const
    }];
  });
  const [locations, journeys, attachments] = await Promise.all([
    loadConnectApprovalLocations(account.companyId, rows.map((row) => ({ profileType: row.profileType, profileId: row.profileId }))),
    loadApprovalJourneySteps(account.companyId, rows.map((row) => row.requestId), {
      table: "hr_wfh_approval_steps", parentColumn: "request_id", orderColumn: "step_order", labelColumn: "step_name",
      actorColumns: ["approver_user_id"], actorNameColumn: "approver_name", actedAtColumn: "decided_at", noteColumn: "decision_note"
    }),
    loadTimeOffAttachments(account.companyId,"wfh",rows.map(row=>row.requestId))
  ]);
  return rows.map((row) => {
    const location = locations.get(`${row.profileType}:${row.profileId}`);
    const { profileId: _profileId, ...rest } = row;
    return {
      ...rest,
      stationCode: location?.stationCode ?? "",
      stationName: location?.stationName ?? "",
      attachment: attachments.get(row.requestId) ?? null,
      journey: approvalJourneySummary(row.requestedAt, row.requesterName, row.stepName, journeys.get(row.requestId) ?? [])
    };
  });
}

export async function decideConnectWfhHrApproval(input: {
  account: ConnectAccount;
  requestId: string;
  decision: "approved" | "returned" | "rejected";
  note?: string;
  defaultIn?: string;
  defaultOut?: string;
}) {
  const scope = await loadConnectAttendanceApproveScope(input.account);
  const actorUserId = scope.actorUserIds[0] ?? null;
  if (!actorUserId || !scope.canFinalize) {
    throw new Error("WFH finalization is not enabled for this account.");
  }
  if (!/^[0-9a-f-]{36}$/i.test(input.requestId) || !["approved", "returned", "rejected"].includes(input.decision)) {
    throw new Error("Choose Apply WFH, Return, or Reject.");
  }
  if (input.decision !== "approved" && String(input.note ?? "").trim().length < 3) {
    throw new Error("Add a note when returning or rejecting WFH.");
  }
  const defaultIn = input.defaultIn ?? "09:00";
  const defaultOut = input.defaultOut ?? "18:00";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(defaultIn) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(defaultOut)) {
    throw new Error("Choose valid fallback IN and OUT times.");
  }

  const access = await loadConnectAccessibleWorkforceIds(input.account, scope);
  const existing = await db().from("hr_wfh_requests")
    .select("id,profile_type,profile_id,status")
    .eq("company_id", input.account.companyId)
    .eq("id", input.requestId)
    .maybeSingle();
  if (existing.error || !existing.data) throw new Error(existing.error?.message ?? "WFH request was not found.");
  if (String(existing.data.status) !== "pending_hr") {
    throw new Error("This WFH request is no longer awaiting Workforce finalization.");
  }
  if (!connectWorkforceMatches(access, String(existing.data.profile_type), String(existing.data.profile_id))) {
    throw new Error("This WFH request is outside your attendance scope.");
  }

  const result = await db().rpc("hr_finalize_wfh_request", {
    p_company_id: input.account.companyId,
    p_request_id: input.requestId,
    p_actor_user_id: actorUserId,
    p_decision: input.decision,
    p_note: input.note ?? null,
    p_reviewer_name: input.account.name ?? input.account.reference ?? "Workforce reviewer",
    p_default_in: defaultIn,
    p_default_out: defaultOut
  });
  if (result.error) throw new Error(result.error.message);
  const payload = result.data as { appliedDates?: string[]; skippedDates?: unknown[] } | null;
  if (input.decision === "approved") {
    return {
      notice: `WFH approved: ${payload?.appliedDates?.length ?? 0} working day(s) approved for WFH credit after shift end; ${payload?.skippedDates?.length ?? 0} date(s) skipped.`
    };
  }
  return { notice: `WFH request ${input.decision}.` };
}
