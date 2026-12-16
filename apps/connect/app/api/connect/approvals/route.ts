import { NextResponse } from "next/server";
import { requireConnectAccount, type ConnectAccount } from "../../../../src/lib/connect-auth";
import { resolveConnectActorUserId, resolveConnectActorUserIds, resolveConnectVisibleApproverUserIds } from "../../../../src/lib/connect-approver-identity";
import { listConnectAttendanceApprovals, listConnectAttendanceHrApprovals, decideConnectAttendanceApproval, decideConnectAttendanceHrApproval, listConnectRosterApprovals, decideConnectRosterApproval, listConnectRosterSwapApprovals, decideConnectRosterSwapApproval, listConnectReturnedRosters, resubmitConnectReturnedRoster, listConnectExitApprovals, decideConnectExitApproval, listConnectExitWithdrawalApprovals, decideConnectExitWithdrawal } from "../../../../src/lib/connect-manager-approvals";
import { listConnectLocationSupportPackages, reviewConnectLocationSupportPackage } from "../../../../src/lib/connect-location-integrity";
import { loadConnectReporteeAccess, normalizeConnectReporteeScope } from "../../../../src/lib/connect-reportee-scope";
import { decideConnectWfhApproval, decideConnectWfhHrApproval, listConnectWfhApprovals, listConnectWfhHrApprovals } from "../../../../src/lib/connect-wfh-data";
import { decideConnectBusinessTripApproval, decideConnectBusinessTripHrApproval, listConnectBusinessTripApprovals, listConnectBusinessTripHrApprovals } from "../../../../src/lib/connect-business-trip-data";
import { supabaseAdmin } from "../../../../src/lib/supabase-admin";
import { userFacingError } from "../../../../src/lib/user-facing-error";
import { approvalJourneySummary, loadApprovalJourneySteps } from "../../../../src/lib/connect-approval-journey";
import { listConnectPayAdvanceApprovals, listConnectPayAdvanceOversight, decideConnectPayAdvanceApproval } from "../../../../src/lib/connect-pay-advance-approval-data";
import { listConnectPaymentApprovals } from "../../../../src/lib/connect-payment-approvals";
import { connectApprovalLocationFromJoin } from "../../../../src/lib/connect-approval-location";
import { isHrPeopleDesignation, isSharedHrLeaveStepName } from "../../../../src/lib/approval-designation-labels";

function db() { if (!supabaseAdmin) throw new Error("Database configuration is unavailable."); return supabaseAdmin; }
function clean(value: unknown) { return String(value ?? "").trim(); }
function relation<T>(value: T | T[] | null | undefined): T | null { return Array.isArray(value) ? value[0] ?? null : value ?? null; }

function accountIsHrPeople(account: ConnectAccount) {
  return isHrPeopleDesignation({ name: account.role ?? "", code: account.designationCode });
}

async function claimSharedHrLeaveStep(input: {
  companyId: string;
  requestId: string;
  actorUserId: string;
  isHrPeople: boolean;
}) {
  if (!input.isHrPeople) return;
  const pending = await db().from("hr_leave_approval_steps")
    .select("id,step_name,approver_user_id")
    .eq("company_id", input.companyId)
    .eq("request_id", input.requestId)
    .eq("status", "pending")
    .order("step_order")
    .limit(1)
    .maybeSingle();
  if (pending.error || !pending.data) return;
  if (!isSharedHrLeaveStepName(pending.data.step_name)) return;
  if (pending.data.approver_user_id === input.actorUserId) return;
  const now = new Date().toISOString();
  let claimed = await db().from("hr_leave_approval_steps").update({
    approver_user_id: input.actorUserId,
    fallback_reason: "Claimed from shared HR leave pool",
    updated_at: now
  }).eq("id", pending.data.id).eq("status", "pending");
  if (claimed.error && /fallback_reason/i.test(claimed.error.message)) {
    claimed = await db().from("hr_leave_approval_steps").update({
      approver_user_id: input.actorUserId,
      updated_at: now
    }).eq("id", pending.data.id).eq("status", "pending");
  }
  if (claimed.error) throw new Error(claimed.error.message);
}

async function selectedAccount(request: Request, body?: Record<string, unknown>) {
  const url = new URL(request.url);
  const accountId = clean(body?.accountId ?? url.searchParams.get("accountId"));
  const profileType = clean(body?.profileType ?? url.searchParams.get("profileType"));
  if (!accountId || !profileType) throw new Error("Account is required.");
  if (profileType !== "user" && profileType !== "employee" && profileType !== "contractor") throw new Error("Approvals are not available for this account.");
  return requireConnectAccount(profileType as ConnectAccount["profileType"], accountId);
}

async function requireActorUserId(account: ConnectAccount, actionLabel: string) {
  const actorUserId = await resolveConnectActorUserId(account);
  if (!actorUserId) {
    throw new Error(`A DropX One manager login is required to ${actionLabel}. Sign in with the mobile number linked to your People record.`);
  }
  return actorUserId;
}

async function listLeaveApprovals(account: ConnectAccount) {
  const approverUserIds = await resolveConnectActorUserIds(account);
  if (!approverUserIds.length) return [];
  const seeSharedHrPool = accountIsHrPeople(account);
  const [assignedResult, sharedResult] = await Promise.all([
    db().from("hr_leave_approval_steps")
      .select("id,request_id,step_order,step_name,status")
      .eq("company_id", account.companyId)
      .in("approver_user_id", approverUserIds)
      .eq("status", "pending")
      .order("created_at"),
    seeSharedHrPool
      ? db().from("hr_leave_approval_steps")
        .select("id,request_id,step_order,step_name,status")
        .eq("company_id", account.companyId)
        .eq("status", "pending")
        .in("step_name", ["HR approval", "HR final approval"])
        .order("created_at")
      : Promise.resolve({ data: [] as Array<{ id: string; request_id: string; step_order: number; step_name: string; status: string }>, error: null })
  ]);
  if (assignedResult.error) throw new Error(assignedResult.error.message);
  if (sharedResult.error) throw new Error(sharedResult.error.message);
  const stepsById = new Map<string, { id: string; request_id: string; step_order: number; step_name: string; status: string }>();
  for (const step of [...(assignedResult.data ?? []), ...(sharedResult.data ?? [])]) {
    if (!stepsById.has(step.id)) stepsById.set(step.id, step);
  }
  const steps = [...stepsById.values()];
  if (!steps.length) return [];
  const requestResult = await db().from("hr_leave_requests")
    .select("id,employee_id,contractor_id,start_date,end_date,days,reason,status,requested_at,hr_leave_types(name,code),employees(full_name,employee_code,stations(station_code,station_name)),contractors(full_name,dropx_id,stations(station_code,station_name))")
    .eq("company_id", account.companyId)
    .eq("status", "pending")
    .in("id", steps.map((step) => step.request_id));
  if (requestResult.error) throw new Error(requestResult.error.message);
  const stepByRequest = new Map(steps.map((step) => [step.request_id, step]));
  // Assigned steps stay explicit; HR seats also share every pending HR approval step.
  const rows = (requestResult.data ?? []).flatMap((request) => {
    const step = stepByRequest.get(request.id);
    if (!step) return [];
    const employee = relation(request.employees);
    const contractor = relation(request.contractors);
    const leaveType = relation(request.hr_leave_types);
    const location = connectApprovalLocationFromJoin(employee?.stations ?? contractor?.stations);
    return [{
      id: step.id,
      requestId: request.id,
      stepName: step.step_name,
      stepOrder: step.step_order,
      leaveType: leaveType?.name ?? "Time off",
      startDate: request.start_date,
      endDate: request.end_date,
      days: request.days,
      reason: request.reason,
      requesterName: employee?.full_name ?? contractor?.full_name ?? "Team member",
      requesterCode: employee?.employee_code ?? contractor?.dropx_id ?? "",
      stationCode: location.stationCode,
      stationName: location.stationName,
      profileType: request.contractor_id ? "contractor" as const : "employee" as const,
      requestedAt: request.requested_at
    }];
  });
  const journeys = await loadApprovalJourneySteps(account.companyId, rows.map((row) => row.requestId), {
    table: "hr_leave_approval_steps", parentColumn: "request_id", orderColumn: "step_order", labelColumn: "step_name",
    actorColumns: ["approver_user_id"], actedAtColumn: "decided_at", noteColumn: "decision_note"
  });
  return rows.map((row) => ({
    ...row,
    journey: approvalJourneySummary(row.requestedAt, row.requesterName, row.stepName, journeys.get(row.requestId) ?? [])
  }));
}

export async function GET(request: Request) {
  try {
    const account = await selectedAccount(request);
    const scope = normalizeConnectReporteeScope(new URL(request.url).searchParams.get("reporteeScope"));
    const reportees = await loadConnectReporteeAccess(account, scope);
    // Immediate = steps assigned to this login only. Entire team also surfaces
    // pending steps assigned to managers below this person on the Org Chart.
    const selfApproverUserIds = await resolveConnectActorUserIds(account);
    const approverUserIds = scope === "team"
      ? await resolveConnectVisibleApproverUserIds(account)
      : selfApproverUserIds;
    const [leaveApprovals, wfhApprovals, wfhHrApprovals, businessTripApprovals, businessTripHrApprovals, locationSupportPackages, attendanceApprovals, attendanceHrApprovals, rosterApprovals, rosterSwapApprovals, returnedRosters, exitApprovals, exitWithdrawalApprovals, payAdvanceApprovals, payAdvanceOversight, paymentApprovals] = await Promise.all([
      listLeaveApprovals(account),
      approverUserIds.length
        ? listConnectWfhApprovals({
            companyId: account.companyId,
            approverUserIds,
            matchesReportee: () => true
          })
        : Promise.resolve([]),
      listConnectWfhHrApprovals(account),
      approverUserIds.length
        ? listConnectBusinessTripApprovals({
            companyId: account.companyId,
            approverUserIds,
            matchesReportee: () => true
          })
        : Promise.resolve([]),
      listConnectBusinessTripHrApprovals(account),
      listConnectLocationSupportPackages(account, reportees),
      listConnectAttendanceApprovals(account, reportees),
      listConnectAttendanceHrApprovals(account, reportees),
      listConnectRosterApprovals(account),
      listConnectRosterSwapApprovals(account, reportees),
      listConnectReturnedRosters(account),
      listConnectExitApprovals(account),
      listConnectExitWithdrawalApprovals(account),
      listConnectPayAdvanceApprovals(account),
      scope === "team" ? listConnectPayAdvanceOversight(account) : Promise.resolve([]),
      listConnectPaymentApprovals(account.companyId, approverUserIds)
    ]);
    return NextResponse.json({
      scope,
      leaveApprovals,
      wfhApprovals,
      wfhHrApprovals,
      businessTripApprovals,
      businessTripHrApprovals,
      locationSupportPackages,
      attendanceApprovals,
      attendanceHrApprovals,
      rosterApprovals,
      rosterSwapApprovals,
      returnedRosters,
      exitApprovals,
      exitWithdrawalApprovals,
      payAdvanceApprovals,
      payAdvanceOversight,
      paymentApprovals
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return NextResponse.json({ error: userFacingError(error, "Unable to load approvals.") }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const account = await selectedAccount(request, body);
    const payAdvanceRequestId = clean(body.payAdvanceRequestId);
    if (payAdvanceRequestId) {
      await decideConnectPayAdvanceApproval(account, payAdvanceRequestId, body.decision, body.note, body.approvedAmount, body.approvedInstallments);
      return NextResponse.json({ notice: "Pay advance decision recorded." });
    }
    const paymentRequestId = clean(body.paymentRequestId);
    if (paymentRequestId) {
      return NextResponse.json({ error: "Station payment requests, including ad hoc DA, Wishmaster, driver and van requests, must be reviewed in OpsPulse.", url: "https://ops.dropxlogistics.com/payments/approvals" }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
    }
    const reviewId = clean(body.reviewId);
    if (reviewId) {
      const decision = clean(body.decision);
      const note = clean(body.note);
      const scope = normalizeConnectReporteeScope(body.reporteeScope);
      const notice = await reviewConnectLocationSupportPackage(account, reviewId, decision, note, scope);
      return NextResponse.json({ ok: true, notice });
    }
    const attendanceRequestId = clean(body.attendanceRequestId);
    if (attendanceRequestId) {
      const decision = clean(body.decision);
      const note = clean(body.note);
      const queue = clean(body.attendanceQueue);
      const notice = queue === "hr"
        ? await decideConnectAttendanceHrApproval(account, attendanceRequestId, decision, note)
        : await decideConnectAttendanceApproval(account, attendanceRequestId, decision, note);
      return NextResponse.json({ ok: true, notice });
    }
    const resubmitRosterPlanId = clean(body.resubmitRosterPlanId);
    if (resubmitRosterPlanId) {
      const notice = await resubmitConnectReturnedRoster(account, resubmitRosterPlanId, body.note);
      return NextResponse.json({ ok: true, notice });
    }
    const rosterPlanId = clean(body.rosterPlanId);
    if (rosterPlanId) {
      const decision = clean(body.decision);
      const note = clean(body.note);
      const notice = await decideConnectRosterApproval(account, rosterPlanId, body.rosterStepId ?? null, decision, note);
      return NextResponse.json({ ok: true, notice });
    }
    const rosterSwapRequestId = clean(body.rosterSwapRequestId);
    if (rosterSwapRequestId) {
      const decision = clean(body.decision);
      const note = clean(body.note);
      const notice = await decideConnectRosterSwapApproval(account, rosterSwapRequestId, decision, note);
      return NextResponse.json({ ok: true, notice });
    }
    const wfhRequestId = clean(body.wfhRequestId);
    if (wfhRequestId) {
      const decision = clean(body.decision);
      const note = clean(body.note);
      const queue = clean(body.wfhQueue);
      if (queue === "hr") {
        if (decision !== "approved" && decision !== "returned" && decision !== "rejected") {
          throw new Error("Choose Apply WFH, Return, or Reject.");
        }
        const result = await decideConnectWfhHrApproval({
          account,
          requestId: wfhRequestId,
          decision: decision as "approved" | "returned" | "rejected",
          note,
          defaultIn: clean(body.defaultIn) || "09:00",
          defaultOut: clean(body.defaultOut) || "18:00"
        });
        return NextResponse.json({ ok: true, notice: result.notice });
      }
      const approverUserId = await requireActorUserId(account, "approve work from home");
      if (decision !== "approved" && decision !== "returned" && decision !== "rejected") throw new Error("Choose Approve, Return or Reject.");
      const result = await decideConnectWfhApproval({
        companyId: account.companyId,
        approverUserId,
        requestId: wfhRequestId,
        decision: decision as "approved" | "returned" | "rejected",
        note
      });
      return NextResponse.json({ ok: true, notice: result.notice });
    }
    const businessTripRequestId = clean(body.businessTripRequestId);
    if (businessTripRequestId) {
      const decision = clean(body.decision);
      const note = clean(body.note);
      const queue = clean(body.businessTripQueue);
      if (queue === "hr") {
        if (decision !== "approved" && decision !== "returned" && decision !== "rejected") {
          throw new Error("Choose Apply Business Trip, Return, or Reject.");
        }
        const result = await decideConnectBusinessTripHrApproval({
          account,
          requestId: businessTripRequestId,
          decision: decision as "approved" | "returned" | "rejected",
          note,
          defaultIn: clean(body.defaultIn) || "09:00",
          defaultOut: clean(body.defaultOut) || "18:00"
        });
        return NextResponse.json({ ok: true, notice: result.notice });
      }
      const approverUserId = await requireActorUserId(account, "approve business trip");
      if (decision !== "approved" && decision !== "returned" && decision !== "rejected") throw new Error("Choose Approve, Return or Reject.");
      const result = await decideConnectBusinessTripApproval({
        companyId: account.companyId,
        approverUserId,
        requestId: businessTripRequestId,
        decision: decision as "approved" | "returned" | "rejected",
        note
      });
      return NextResponse.json({ ok: true, notice: result.notice });
    }
    const exitWithdrawalCaseId = clean(body.exitWithdrawalCaseId);
    if (exitWithdrawalCaseId) {
      const decision = clean(body.decision);
      const note = clean(body.note);
      const notice = await decideConnectExitWithdrawal(account, exitWithdrawalCaseId, decision, note);
      return NextResponse.json({ ok: true, notice });
    }
    const exitApprovalId = clean(body.exitApprovalId);
    if (exitApprovalId) {
      const decision = clean(body.decision);
      const note = clean(body.note);
      const notice = await decideConnectExitApproval(account, exitApprovalId, decision, note);
      return NextResponse.json({ ok: true, notice });
    }
    const approverUserId = await requireActorUserId(account, "approve time off");
    const requestId = clean(body.requestId);
    const decision = clean(body.decision);
    const note = clean(body.note);
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) throw new Error("Leave request is invalid.");
    if (decision !== "approved" && decision !== "rejected") throw new Error("Choose Approve or Reject.");
    await claimSharedHrLeaveStep({
      companyId: account.companyId,
      requestId,
      actorUserId: approverUserId,
      isHrPeople: accountIsHrPeople(account)
    });
    const result = await db().rpc("hr_decide_leave_step", {
      p_company_id: account.companyId,
      p_request_id: requestId,
      p_actor_user_id: approverUserId,
      p_decision: decision,
      p_note: note
    });
    if (result.error) throw new Error(result.error.message);
    return NextResponse.json({
      ok: true,
      notice: result.data === "approved"
        ? "Time-off request approved."
        : result.data === "rejected"
          ? "Time-off request rejected."
          : "Approved and routed to the next approver."
    });
  } catch (error) {
    return NextResponse.json({ error: userFacingError(error, "Unable to update this approval. Please try again.") }, { status: 400 });
  }
}
