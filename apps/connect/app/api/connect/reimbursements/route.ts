import { calculateMileage, mileageRates, mileageLabel, proofKind, validateTravelMode, validProofTarget, validateDays, type Mileage } from "@/lib/expense-day";
import { randomUUID } from "crypto";
import { userFacingError } from "@/lib/user-facing-error";
import { NextResponse } from "next/server";
import { requireConnectAccount, type ConnectAccount } from "../../../../src/lib/connect-auth";
import { resolveConnectActorUserId, resolveConnectActorUserIds } from "../../../../src/lib/connect-approver-identity";
import {
  activeExpenseCategories,
  connectApproverIdentity,
  expenseCategoriesForPolicy,
  expenseIdentity,
  expensePayoutReadiness,
  expenseWorkerType,
  isDirectExpenseRequester,
  resolveExpenseApprovers,
  resolveExpenseClaimRequestAssignees
} from "../../../../src/lib/connect-expense-data";
import { carryForwardApprovedExpenseRequest, type ApprovedExpenseRequest } from "../../../../src/lib/expense-approval-carry-forward";
import {
  isExpensePurposeCode,
  normalizeExpectedExpenses,
  validateRequestExpenseAmounts,
  purposeLabel,
  sumExpectedExpenses
} from "../../../../src/lib/expense-request-form";
import { notifyExpenseUser, dismissExpenseApprovalNotifications } from "../../../../src/lib/connect-expense-notifications";
import { normalizeConnectReporteeScope } from "../../../../src/lib/connect-reportee-scope";
import { mergeExpenseReceiptsToPdf } from "../../../../src/lib/merge-expense-receipts";
import { supabaseAdmin } from "../../../../src/lib/supabase-admin";
import { approvalJourneySummary, loadApprovalJourneySteps } from "../../../../src/lib/connect-approval-journey";
import { lastExpenseReturnFromEvents } from "../../../../src/lib/approval-return-history";
import type { ExpensePolicyQuote } from "../../../../src/lib/reimbursement-policy";

export const maxDuration = 300;

const allowedReceiptTypes = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
const maxReceiptBytes = 10 * 1024 * 1024;

type StagedReceipt = {
  itemId?: string;
  proof?: string;
  contentType: string;
  fileName: string;
  path: string;
  size: number;
};

function db() { if (!supabaseAdmin) throw new Error("Database configuration is unavailable."); return supabaseAdmin; }
function clean(value: unknown) { return String(value ?? "").trim(); }
function safeFileName(value: string) { return value.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 120) || "receipt"; }
function relation<T>(value: T | T[] | null | undefined): T | null { return Array.isArray(value) ? value[0] ?? null : value ?? null; }
/** Embedded rows arrive unordered; reviewers must see lines in the order the claimant entered them. */
function inEntryOrder<T extends { sort_order?: number | null; expense_date: string }>(items: T[] | null | undefined) {
  return [...(items ?? [])].sort((left, right) => Number(left.sort_order ?? 0) - Number(right.sort_order ?? 0) || left.expense_date.localeCompare(right.expense_date));
}

function stagedReceiptPrefix(account: ConnectAccount) {
  return `${account.companyId}/staging/${account.profileType}/${account.id}/`;
}

function receiptMetadata(value: unknown): Array<{ contentType: string; fileName: string; size: number }> {
  if (!Array.isArray(value) || !value.length || value.length > 20) throw new Error("Attach between 1 and 20 receipt files.");
  return value.map((entry) => {
    const row = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
    const fileName = safeFileName(clean(row.fileName));
    const contentType = clean(row.contentType).toLowerCase();
    const size = Number(row.size);
    if (!fileName || !allowedReceiptTypes.has(contentType)) throw new Error("Receipts must be PDF, JPG, PNG or WebP.");
    if (!Number.isFinite(size) || size <= 0 || size > maxReceiptBytes) throw new Error("Each receipt must be 10 MB or smaller.");
    return { contentType, fileName, size };
  });
}

async function prepareReceiptUploads(form: FormData, account: ConnectAccount) {
  const files = receiptMetadata(JSON.parse(clean(form.get("receipts")) || "[]"));
  const prefix = stagedReceiptPrefix(account);
  const uploads = await Promise.all(files.map(async (file) => {
    const path = `${prefix}${randomUUID()}-${file.fileName}`;
    const signed = await db().storage.from("hr-expense-receipts").createSignedUploadUrl(path);
    if (signed.error || !signed.data) throw new Error(signed.error?.message ?? "Unable to prepare receipt upload.");
    return { ...file, path, signedUrl: signed.data.signedUrl, token: signed.data.token };
  }));
  return NextResponse.json({ uploads }, { headers: { "Cache-Control": "private, no-store" } });
}

async function discardStagedReceipts(form: FormData, account: ConnectAccount) {
  const paths = JSON.parse(clean(form.get("paths")) || "[]") as unknown;
  const prefix = stagedReceiptPrefix(account);
  const safePaths = Array.isArray(paths)
    ? paths.map(clean).filter((path) => path.startsWith(prefix)).slice(0, 130)
    : [];
  if (safePaths.length) await db().storage.from("hr-expense-receipts").remove(safePaths);
  return NextResponse.json({ ok: true });
}

async function signedAttachments(value: Array<{ id: string; item_id: string | null; file_name: string; content_type: string | null; storage_path: string; document_kind?: string | null }> | null | undefined) {
  return Promise.all((value ?? []).map(async (attachment) => {
    const signed = await db().storage.from("hr-expense-receipts").createSignedUrl(attachment.storage_path, 15 * 60);
    return { id: attachment.id, item_id: attachment.item_id, file_name: attachment.file_name, content_type: attachment.content_type, document_kind: attachment.document_kind ?? "receipt", url: signed.data?.signedUrl ?? null };
  }));
}

async function stationCodesForIds(companyId: string, stationIds: string[] | null | undefined) {
  const ids = [...new Set((stationIds ?? []).filter(Boolean))];
  if (!ids.length) return [] as string[];
  const result = await db().from("stations").select("id,station_code").eq("company_id", companyId).in("id", ids);
  if (result.error) throw new Error(result.error.message);
  const codeById = new Map((result.data ?? []).map((station) => [station.id, String(station.station_code ?? "").trim()]));
  return ids.map((id) => codeById.get(id)).filter((code): code is string => Boolean(code));
}

async function claimRequestContext(companyId: string, claimRequestId: string | null | undefined) {
  if (!claimRequestId) return { requestNote: null as string | null, visitStations: [] as string[] };
  const result = await db().from("hr_expense_claim_requests")
    .select("notes,visit_station_ids")
    .eq("company_id", companyId)
    .eq("id", claimRequestId)
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  return {
    requestNote: result.data?.notes ? String(result.data.notes) : null,
    visitStations: await stationCodesForIds(companyId, result.data?.visit_station_ids as string[] | null | undefined)
  };
}

async function selectedAccount(request: Request, body?: Record<string, unknown>, approverAccess = false) {
  const url = new URL(request.url);
  const accountId = clean(body?.accountId ?? url.searchParams.get("accountId"));
  const profileType = clean(body?.profileType ?? url.searchParams.get("profileType"));
  if (!accountId || !profileType || (!expenseWorkerType(profileType) && !(approverAccess && profileType === "user"))) {
    throw new Error(approverAccess ? "Select an authorised approver account." : "Select an employee or independent contractor account.");
  }
  return requireConnectAccount(profileType as ConnectAccount["profileType"], accountId);
}

async function approvalPayload(companyId: string, userIds: string[]) {
  if (!userIds.length) return [];
  const result = await db().from("hr_expense_approval_steps")
    .select("id,claim_id,step_order,step_name,stage_code,status,hr_expense_claims(id,claim_no,purpose,total_claimed,trip_from,trip_to,claim_request_id,status,current_step,submitted_at,employee_id,contractor_id,employees(full_name,employee_code),contractors(full_name,dropx_id),hr_expense_items(finance_policy_snapshot,id,expense_date,merchant,description,amount,approved_amount,quantity,reviewer_note,sort_order,hr_expense_categories(id,name,code)),hr_expense_attachments(id,item_id,file_name,content_type,storage_path,document_kind))")
    .eq("company_id", companyId).in("approver_user_id", userIds).eq("status", "pending").order("created_at");
  if (result.error) throw new Error(result.error.message);
  // Claim steps are assigned explicitly (RM / finance head). Do not require org-chart reportee scope —
  // finance L2 is often outside the claimant's reporting tree.
  const rows = await Promise.all((result.data ?? []).flatMap((step) => {
    const claim = relation(step.hr_expense_claims);
    if (!claim || claim.status !== "pending_approval" || claim.current_step !== step.step_order) return [];
    const employee = relation(claim.employees);
    const contractor = relation(claim.contractors);
    return [(async () => {
      const linkedRequest = await claimRequestContext(companyId, claim.claim_request_id as string | null | undefined);
      return {
        kind: "claim" as const,
        ...step,
        claim: {
          ...claim,
          hr_expense_items: inEntryOrder(claim.hr_expense_items),
          requesterName: employee?.full_name ?? contractor?.full_name ?? "Team member",
          requesterCode: employee?.employee_code ?? contractor?.dropx_id ?? "",
          requestNote: linkedRequest.requestNote,
          visitStations: linkedRequest.visitStations,
          attachments: await signedAttachments(claim.hr_expense_attachments)
        }
      };
    })()];
  }));
  const claimIds = [...new Set(rows.map((row) => row.claim.id))];
  const [journeys, returnEvents] = await Promise.all([
    loadApprovalJourneySteps(companyId, claimIds, {
      table: "hr_expense_approval_steps", parentColumn: "claim_id", orderColumn: "step_order", labelColumn: "step_name",
      actorColumns: ["decided_by", "approver_user_id"], actedAtColumn: "decided_at", noteColumn: "decision_note"
    }),
    claimIds.length
      ? db().from("hr_expense_events")
        .select("claim_id,event_type,comments,created_at,actor_name")
        .eq("company_id", companyId)
        .in("claim_id", claimIds)
        .eq("event_type", "returned")
        .order("created_at", { ascending: false })
      : Promise.resolve({ data: [] as Array<{ claim_id: string; event_type: string; comments: string | null; created_at: string; actor_name: string | null }>, error: null })
  ]);
  if (returnEvents.error && !/does not exist|schema cache/i.test(returnEvents.error.message)) {
    throw new Error(returnEvents.error.message);
  }
  const eventsByClaim = new Map<string, Array<{ event_type: string; comments: string | null; created_at: string; actor_name: string | null }>>();
  for (const event of returnEvents.data ?? []) {
    const list = eventsByClaim.get(event.claim_id) ?? [];
    list.push(event);
    eventsByClaim.set(event.claim_id, list);
  }
  return rows.map((row) => ({
    ...row,
    previousReturn: lastExpenseReturnFromEvents(eventsByClaim.get(row.claim.id) ?? []),
    journey: approvalJourneySummary(row.claim.submitted_at, row.claim.requesterName, row.step_name, journeys.get(row.claim.id) ?? [])
  }));
}

/**
 * Claims this approver has already decided (approved / returned / rejected),
 * newest decision first, with the full claim, items, bills and journey.
 * Paged: 10 per page.
 */
const APPROVAL_HISTORY_PAGE_SIZE = 10;
async function approvalHistoryPayload(companyId: string, userIds: string[], page: number) {
  if (!userIds.length) return { items: [], page: 1, pageSize: APPROVAL_HISTORY_PAGE_SIZE, total: 0 };
  const from = (page - 1) * APPROVAL_HISTORY_PAGE_SIZE;
  const result = await db().from("hr_expense_approval_steps")
    .select("id,claim_id,step_order,step_name,stage_code,status,decision_note,decided_at,hr_expense_claims(id,claim_no,purpose,total_claimed,total_approved,trip_from,trip_to,status,current_step,submitted_at,employee_id,contractor_id,employees(full_name,employee_code),contractors(full_name,dropx_id),hr_expense_items(finance_policy_snapshot,id,expense_date,merchant,description,amount,approved_amount,quantity,reviewer_note,sort_order,hr_expense_categories(id,name,code)),hr_expense_attachments(id,item_id,file_name,content_type,storage_path,document_kind))", { count: "exact" })
    .eq("company_id", companyId)
    .or(`approver_user_id.in.(${userIds.join(",")}),decided_by.in.(${userIds.join(",")})`)
    .in("status", ["approved", "returned", "rejected"])
    .order("decided_at", { ascending: false, nullsFirst: false })
    .range(from, from + APPROVAL_HISTORY_PAGE_SIZE - 1);
  if (result.error) throw new Error(result.error.message);
  const rows = await Promise.all((result.data ?? []).flatMap((step) => {
    const claim = relation(step.hr_expense_claims);
    if (!claim) return [];
    const employee = relation(claim.employees);
    const contractor = relation(claim.contractors);
    return [(async () => ({
      kind: "claim" as const,
      ...step,
      claim: {
        ...claim,
        hr_expense_items: inEntryOrder(claim.hr_expense_items),
        requesterName: employee?.full_name ?? contractor?.full_name ?? "Team member",
        requesterCode: employee?.employee_code ?? contractor?.dropx_id ?? "",
        attachments: await signedAttachments(claim.hr_expense_attachments)
      }
    }))()];
  }));
  const journeys = await loadApprovalJourneySteps(companyId, rows.map((row) => row.claim.id), {
    table: "hr_expense_approval_steps", parentColumn: "claim_id", orderColumn: "step_order", labelColumn: "step_name",
    actorColumns: ["decided_by", "approver_user_id"], actedAtColumn: "decided_at", noteColumn: "decision_note"
  });
  return {
    items: rows.map((row) => ({
      ...row,
      journey: approvalJourneySummary(row.claim.submitted_at, row.claim.requesterName, row.step_name, journeys.get(row.claim.id) ?? [])
    })),
    page,
    pageSize: APPROVAL_HISTORY_PAGE_SIZE,
    total: result.count ?? rows.length
  };
}

/** Same current-owner rule as People and the decision RPC; oversight is read-only. */
async function preRequestApprovalPayload(companyId: string, userIds: string[]) {
  if (!userIds.length) return [];
  const result = await db().from("hr_expense_claim_request_assignees")
    .select("id,request_id,assignee_role,status,approver_user_id,hr_expense_claim_requests(id,request_no,purpose,purpose_code,estimated_amount,trip_from,trip_to,notes,expected_expenses,status,created_at,employee_id,contractor_id,employees(full_name,employee_code),contractors(full_name,dropx_id))")
    .eq("company_id", companyId).in("approver_user_id", userIds).eq("assignee_role", "reporting_manager").eq("status", "pending").order("created_at");
  if (result.error) throw new Error(result.error.message);
  const rows = (result.data ?? []).flatMap((row) => {
    const request = relation(row.hr_expense_claim_requests);
    if (!request || request.status !== "pending") return [];
    const employee = relation(request.employees);
    const contractor = relation(request.contractors);
    return [{
      kind: "pre_request" as const,
      id: row.id,
      request_id: row.request_id,
      assignee_role: row.assignee_role,
      status: row.status,
      request: {
        ...request,
        // The purpose/estimated_amount/notes shown here were previously the
        // ONLY detail the approver saw for a pre-spend Request - the expense-
        // head breakdown the requester actually entered on submission
        // (expected_expenses) was captured but never selected/shown at
        // approval time. Normalized the same way the requester's own "My
        // Requests" listing already does (see normalizeExpectedExpenses usage
        // further down in this file).
        expected_expenses: normalizeExpectedExpenses(request.expected_expenses),
        requesterName: employee?.full_name ?? contractor?.full_name ?? "Team member",
        requesterCode: employee?.employee_code ?? contractor?.dropx_id ?? ""
      }
    }];
  });
  const journeys = await loadApprovalJourneySteps(companyId, rows.map((row) => row.request_id), {
    table: "hr_expense_claim_request_assignees", parentColumn: "request_id", orderColumn: "created_at", labelColumn: "assignee_role",
    actorColumns: ["approver_user_id"], actedAtColumn: "decided_at", noteColumn: "decision_note"
  });
  return rows.map((row) => ({
    ...row,
    journey: approvalJourneySummary(row.request.created_at, row.request.requesterName, row.assignee_role, journeys.get(row.request_id) ?? [])
  }));
}

/** All-team view of pending pre-requests for Finance Head/Managing Partner viewers who are not the requester's direct reporting manager. */
async function preRequestOversightSummary(account: ConnectAccount) {
  if (!await hasOrganizationExpenseVisibility(account)) return [];
  const result = await db().from("hr_expense_claim_requests")
    .select("id,request_no,purpose,estimated_amount,trip_from,trip_to,status,created_at,employee_id,contractor_id,employees(full_name,employee_code),contractors(full_name,dropx_id),hr_expense_claim_request_assignees(assignee_role,status,approver_user_id)")
    .eq("company_id", account.companyId).eq("status", "pending").order("created_at", { ascending: false }).limit(100);
  if (result.error) throw new Error(result.error.message);
  return (result.data ?? []).map((request) => {
    const employee = relation(request.employees);
    const contractor = relation(request.contractors);
    const assignees = request.hr_expense_claim_request_assignees ?? [];
    return {
      id: request.id,
      request_no: request.request_no,
      purpose: request.purpose,
      estimated_amount: request.estimated_amount,
      trip_from: request.trip_from,
      trip_to: request.trip_to,
      status: assignees.find((assignee) => assignee.status === "pending")?.assignee_role ?? "pending",
      created_at: request.created_at,
      requesterName: employee?.full_name ?? contractor?.full_name ?? "Team member",
      requesterCode: employee?.employee_code ?? contractor?.dropx_id ?? ""
    };
  });
}

async function hasOrganizationExpenseVisibility(account: ConnectAccount) {
  if (account.profileType !== "user") return false;
  const identity = await connectApproverIdentity(account);
  if (identity.assignment.is_top_level) return true;
  // A historic Finance ceiling alone does not authorise paying a mileage rate.
  if (Number(process.env.DROPX_CONFIRMED_CAR_RATE) !== mileageRates.car || !identity.assignment.designation_id) return false;
  const designation = await db().from("designations").select("code,name")
    .eq("company_id", account.companyId).eq("id", identity.assignment.designation_id).maybeSingle();
  if (designation.error) throw new Error(designation.error.message);
  const code = String(designation.data?.code ?? "").toUpperCase().replaceAll("-", "_");
  const name = String(designation.data?.name ?? "").toLowerCase();
  return ["MP", "MANAGING_PARTNER"].includes(code) || name.includes("managing partner");
}

async function expenseOversightSummary(account: ConnectAccount) {
  if (!await hasOrganizationExpenseVisibility(account)) return [];
  const result = await db().from("hr_expense_claims")
    .select("id,claim_no,purpose,total_claimed,total_approved,status,current_step,submitted_at,created_at,employees(full_name,employee_code),contractors(full_name,dropx_id)")
    .eq("company_id", account.companyId).order("created_at", { ascending: false }).limit(100);
  if (result.error) throw new Error(result.error.message);
  return (result.data ?? []).map((claim) => {
    const employee = relation(claim.employees);
    const contractor = relation(claim.contractors);
    return {
      id: claim.id,
      claim_no: claim.claim_no,
      purpose: claim.purpose,
      total_claimed: claim.total_claimed,
      total_approved: claim.total_approved,
      status: claim.status,
      current_step: claim.current_step,
      submitted_at: claim.submitted_at ?? claim.created_at,
      requesterName: employee?.full_name ?? contractor?.full_name ?? "Team member",
      requesterCode: employee?.employee_code ?? contractor?.dropx_id ?? ""
    };
  });
}

async function expenseOversightDetail(account: ConnectAccount, claimId: string) {
  if (!await hasOrganizationExpenseVisibility(account)) throw new Error("Organisation-wide reimbursement visibility is not available for this account.");
  const result = await db().from("hr_expense_claims")
    .select("id,claim_no,purpose,total_claimed,total_approved,trip_from,trip_to,claim_request_id,status,current_step,submitted_at,created_at,employees(full_name,employee_code),contractors(full_name,dropx_id),hr_expense_items(finance_policy_snapshot,id,expense_date,merchant,description,amount,approved_amount,quantity,reviewer_note,sort_order,hr_expense_categories(id,name,code)),hr_expense_attachments(id,item_id,file_name,content_type,storage_path,document_kind),hr_expense_approval_steps(id,step_order,step_name,stage_code,approver_user_id,status,decision_note,decided_at)")
    .eq("company_id", account.companyId).eq("id", claimId).maybeSingle();
  if (result.error || !result.data) throw new Error(result.error?.message ?? "Reimbursement claim was not found.");
  const claim = result.data;
  const employee = relation(claim.employees);
  const contractor = relation(claim.contractors);
  const linkedRequest = await claimRequestContext(account.companyId, claim.claim_request_id as string | null | undefined);
  const userIds = [...new Set((claim.hr_expense_approval_steps ?? []).map((step) => step.approver_user_id).filter(Boolean))];
  const profiles = userIds.length
    ? await db().from("profiles").select("id,full_name").eq("company_id", account.companyId).in("id", userIds)
    : { data: [], error: null };
  if (profiles.error) throw new Error(profiles.error.message);
  const nameByUser = new Map((profiles.data ?? []).map((profile) => [profile.id, profile.full_name || "Approver"]));
  return {
    id: claim.id,
    claim_no: claim.claim_no,
    purpose: claim.purpose,
    total_claimed: claim.total_claimed,
    total_approved: claim.total_approved,
    trip_from: claim.trip_from,
    trip_to: claim.trip_to,
    requestNote: linkedRequest.requestNote,
    visitStations: linkedRequest.visitStations,
    status: claim.status,
    submitted_at: claim.submitted_at ?? claim.created_at,
    requesterName: employee?.full_name ?? contractor?.full_name ?? "Team member",
    requesterCode: employee?.employee_code ?? contractor?.dropx_id ?? "",
    items: inEntryOrder(claim.hr_expense_items),
    attachments: await signedAttachments(claim.hr_expense_attachments),
    steps: [...(claim.hr_expense_approval_steps ?? [])].sort((left, right) => left.step_order - right.step_order).map((step) => ({
      ...step,
      approver_name: nameByUser.get(step.approver_user_id) ?? "Approver"
    }))
  };
}

async function carAllowed(companyId: string, identity: Awaited<ReturnType<typeof expenseIdentity>>) {
  // A historic Finance ceiling alone does not authorise paying a mileage rate.
  if (Number(process.env.DROPX_CONFIRMED_CAR_RATE) !== mileageRates.car || !identity.assignment.designation_id) return false;
  const { data, error } = await db().from("designations").select("code").eq("company_id",companyId)
    .eq("id",identity.assignment.designation_id).eq("is_active",true).maybeSingle();
  if (error || !data) return false;
  return ["HLM","NH","FINMGR"].includes(data.code) ||
    (data.code === "MANAGING_PARTNER" && identity.personId === "e7393e16-52b4-4c9e-b105-6045ee7cbe26");
}

async function claimPayload(account: ConnectAccount) {
  const identity = await expenseIdentity(account);
  const workerColumn = identity.workerType === "employee" ? "employee_id" : "contractor_id";
  const [categories, payout, claimsResult, requestsResult, stationsResult] = await Promise.all([
    activeExpenseCategories(account),
    expensePayoutReadiness(account),
    db().from("hr_expense_claims")
      .select("id,claim_no,claim_request_id,purpose,trip_from,trip_to,total_claimed,total_approved,status,current_step,submitted_at,created_at,return_reason,rejection_reason,payment_request_id,hr_expense_items(finance_policy_snapshot,id,expense_date,merchant,description,amount,approved_amount,quantity,reviewer_note,sort_order,hr_expense_categories(id,name,code)),hr_expense_attachments(id,item_id,file_name,content_type,storage_path,document_kind),hr_expense_approval_steps(id,step_order,step_name,approver_user_id,status,decision_note,decided_by,decided_at),hr_expense_events(id,event_type,from_status,to_status,actor_name,actor_role,comments,metadata,created_at),payment_requests(request_no,status,approval_status,utr_cin,bank_status,bank_processing_remarks,processing_started_at,processed_at)")
      .eq("company_id", account.companyId).eq(workerColumn, account.id).order("created_at", { ascending: false }).limit(50),
    db().from("hr_expense_claim_requests")
      .select("id,request_no,purpose,purpose_code,estimated_amount,trip_from,trip_to,notes,visit_station_ids,expected_expenses,status,decision_note,decided_at,consumed_claim_id,created_at,hr_expense_claim_request_assignees(id,assignee_role,approver_user_id,status,decision_note,decided_at)")
      .eq("company_id", account.companyId).eq(workerColumn, account.id).order("created_at", { ascending: false }).limit(50),
    db().from("stations")
      .select("id,station_code,station_name,region,cluster_name")
      .eq("company_id", account.companyId)
      .eq("is_active", true)
      .or("hide_from_location_list.is.null,hide_from_location_list.eq.false")
      .order("station_code")
  ]);
  if (claimsResult.error) throw new Error(claimsResult.error.message ?? "Unable to load reimbursements.");
  if (requestsResult.error) throw new Error(requestsResult.error.message ?? "Unable to load reimbursement requests.");
  if (stationsResult.error) throw new Error(stationsResult.error.message ?? "Unable to load stations.");
  const stations = (stationsResult.data ?? []).map((station) => ({
    id: station.id as string,
    code: String(station.station_code ?? ""),
    name: String(station.station_name ?? station.station_code ?? ""),
    region: station.region ? String(station.region) : null,
    cluster: station.cluster_name ? String(station.cluster_name) : null
  }));
  const stationById = new Map(stations.map((station) => [station.id, station]));
  const stepUserIds = [...new Set((claimsResult.data ?? []).flatMap((claim) =>
    (claim.hr_expense_approval_steps ?? []).map((step) => step.approver_user_id).filter(Boolean)
  ))];
  const assigneeUserIds = [...new Set((requestsResult.data ?? []).flatMap((request) =>
    (request.hr_expense_claim_request_assignees ?? []).map((assignee) => assignee.approver_user_id).filter(Boolean)
  ))];
  const profileIds = [...new Set([...stepUserIds, ...assigneeUserIds])];
  const profiles = profileIds.length
    ? await db().from("profiles").select("id,full_name").eq("company_id", account.companyId).in("id", profileIds)
    : { data: [], error: null };
  if (profiles.error) throw new Error(profiles.error.message);
  const nameByUserId = new Map((profiles.data ?? []).map((profile) => [profile.id, profile.full_name ?? "Approver"]));
  const claims = await Promise.all((claimsResult.data ?? []).map(async (claim) => ({
    ...claim,
    payment: relation(claim.payment_requests),
    items: inEntryOrder(claim.hr_expense_items),
    steps: [...(claim.hr_expense_approval_steps ?? [])]
      .sort((a, b) => a.step_order - b.step_order)
      .map((step) => ({
        ...step,
        approver_name: nameByUserId.get(step.approver_user_id) ?? "Approver"
      })),
    events: [...(claim.hr_expense_events ?? [])].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)),
    attachments: await signedAttachments(claim.hr_expense_attachments)
  })));
  const preRequests = (requestsResult.data ?? []).map((request) => {
    const visitStationIds = Array.isArray(request.visit_station_ids) ? request.visit_station_ids as string[] : [];
    return {
      ...request,
      purpose_label: purposeLabel(request.purpose_code, request.purpose),
      expected_expenses: normalizeExpectedExpenses(request.expected_expenses),
      visit_stations: visitStationIds.map((id) => stationById.get(id)).filter(Boolean),
      assignees: (request.hr_expense_claim_request_assignees ?? []).map((assignee) => ({
        ...assignee,
        approver_name: nameByUserId.get(assignee.approver_user_id) ?? "Approver"
      }))
    };
  });
  const actorUserIds = await resolveConnectActorUserIds(account);
  const [approvals, preRequestApprovals] = await Promise.all([
    approvalPayload(account.companyId, actorUserIds),
    preRequestApprovalPayload(account.companyId, actorUserIds)
  ]);
  return { carAllowed: await carAllowed(account.companyId, identity),
    categories: categories.filter(c => !["BIKE_MILEAGE","OWN_CAR_MILEAGE"].includes(c.code)), stations, payout, claims, preRequests, approvals, preRequestApprovals };
}


async function expenseApprovalGuidePayload(account: ConnectAccount) {
  if (!expenseWorkerType(account.profileType)) throw new Error("Select your employee or contractor profile to view your approval route.");
  const direct = await isDirectExpenseRequester(account);
  let requestApproval: { label: string; approverName: string; detail: string };
  if (direct.direct) {
    requestApproval = {
      label: "Prior expense request",
      approverName: "Automatically approved",
      detail: "Your top-level assignment has no reporting manager. Prior approval is recorded automatically before claim submission."
    };
  } else {
    const requestRoute = await resolveExpenseClaimRequestAssignees(account);
    const manager = requestRoute.assignees[0];
    const profile = await db().from("profiles").select("full_name")
      .eq("company_id", account.companyId).eq("id", manager.approver_user_id).maybeSingle();
    if (profile.error) throw new Error(profile.error.message);
    requestApproval = {
      label: "Prior expense request",
      approverName: profile.data?.full_name || "Your reporting manager",
      detail: "Obtain this approval before booking, travelling, purchasing, or incurring the expense."
    };
  }

  const claimRoute = await resolveExpenseApprovers(account, 1);
  const financeIndex = claimRoute.steps.findIndex((step) => step.stage_code === "finance");
  const claimSteps = claimRoute.steps.map((step, index) => ({
    order: index + 1,
    kind: index === financeIndex ? "finance" : "manager",
    label: step.step_name,
    approverName: step.approver_name || "Configured approver",
    detail: index === financeIndex
      ? "Finance verifies every expense head, receipt, policy limit, eligible amount, and any exception. Approve, return, or reject are available."
      : index === 0
        ? "First reporting-manager review."
        : "Second reporting-manager review, when another active manager exists above the first."
  }));
  claimSteps.splice(Math.max(financeIndex, 0), 0, {
    order: 0,
    kind: "conditional",
    label: "Policy exception approval (conditional)",
    approverName: "Configured in Finance policy",
    detail: "Appears only when an expense exceeds a rule configured for special approval. Capped rules do not add an approval; their payable amount is reduced automatically."
  });
  const orderedClaimSteps = claimSteps.map((step, index) => ({ ...step, order: index + 1 }));
  return {
    requestApproval,
    claimSteps: orderedClaimSteps,
    payment: {
      label: "Payment Processing",
      approverName: "Finance payment team",
      detail: "The payment task is created only after the final Finance approval, using the policy-eligible amount. Payment status and UTR remain trackable here."
    }
  };
}

export async function GET(request: Request) {
  try {
    const account = await selectedAccount(request, undefined, true);
    const url = new URL(request.url);
    const kind = url.searchParams.get("kind");
    if (kind === "carry_forward_form") {
      if (!await hasOrganizationExpenseVisibility(account)) throw new Error("Organisation-level reimbursement access is required.");
      const claimId = clean(url.searchParams.get("claimId"));
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(claimId)) {
        throw new Error("Select a valid reimbursement claim.");
      }
      return new Response(`<!doctype html><html><head><meta name="robots" content="noindex"><title>Reconcile reimbursement</title></head><body><main><h1>Reconcile prior approval</h1><p>This action applies the approved expense-request manager decision only when the claim remains within the approved total and expense breakdown. Finance remains mandatory.</p><form method="post" action="/api/connect/reimbursements"><input type="hidden" name="kind" value="carry_forward_request_approval"><input type="hidden" name="accountId" value="${account.id}"><input type="hidden" name="profileType" value="user"><input type="hidden" name="claimId" value="${claimId}"><button type="submit">Reconcile and move to Finance</button></form></main></body></html>`, {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "x-robots-tag": "noindex" }
      });
    }
    if (kind === "approval_guide") {
      const guide = await expenseApprovalGuidePayload(account);
      return NextResponse.json({ guide }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (kind === "approval_history") {
      const page = Math.max(1, Math.min(500, Number(url.searchParams.get("page")) || 1));
      const history = await approvalHistoryPayload(account.companyId, await resolveConnectActorUserIds(account), page);
      return NextResponse.json({ history }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (kind === "oversight_claim") {
      const claimId = clean(url.searchParams.get("claimId"));
      if (!claimId) throw new Error("Select a reimbursement claim.");
      const claim = await expenseOversightDetail(account, claimId);
      return NextResponse.json({ claim }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const currentPolicy = await db().from("finance_reimbursement_documents").select("id,title,version_label,effective_from,storage_path,file_name").eq("company_id", account.companyId).eq("is_current", true).maybeSingle();
    if (currentPolicy.error) throw new Error("Unable to load the current Finance policy.");
    if (kind === "policy_document") {
      if (!currentPolicy.data) return NextResponse.json({ error: "No policy has been published." }, { status: 404 });
      const download = new URL(request.url).searchParams.get("download") === "1";
      const signed = await db().storage.from("finance-reimbursement-policies").createSignedUrl(currentPolicy.data.storage_path, 120, download ? { download: currentPolicy.data.file_name } : undefined);
      if (signed.error || !signed.data) throw new Error("Unable to open the policy PDF.");
      return new Response(null, { status: 302, headers: { Location: signed.data.signedUrl, "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } });
    }
    const policyDocument = currentPolicy.data ? { id: currentPolicy.data.id, title: currentPolicy.data.title, version_label: currentPolicy.data.version_label, effective_from: currentPolicy.data.effective_from } : null;
    const scope = normalizeConnectReporteeScope(url.searchParams.get("reporteeScope"));
    if (account.profileType === "user") {
      const actorUserIds = await resolveConnectActorUserIds(account);
      const [approvals, preRequestApprovals, expenseOversight, preRequestOversight] = await Promise.all([
        approvalPayload(account.companyId, actorUserIds),
        preRequestApprovalPayload(account.companyId, actorUserIds),
        scope === "team" ? expenseOversightSummary(account) : Promise.resolve([]),
        scope === "team" ? preRequestOversightSummary(account) : Promise.resolve([])
      ]);
      return NextResponse.json({
        categories: [],
        stations: [],
        payout: { ready: false, message: null },
        claims: [],
        preRequests: [],
        approvals,
        preRequestApprovals,
        expenseOversight,
        preRequestOversight,
        policyDocument,
        scope
      }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const payload = await claimPayload(account);
    return NextResponse.json({ ...payload, scope, policyDocument }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return NextResponse.json({ error: userFacingError(error, "Unable to load reimbursements.") }, { status: 400 });
  }
}

function stagedUploads(value: FormDataEntryValue | null, account: ConnectAccount, label: string): StagedReceipt[] {
  const parsed = JSON.parse(clean(value) || "[]") as unknown;
  const uploads: StagedReceipt[] = Array.isArray(parsed) ? parsed.map((entry) => {
    const row = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
    return {
      contentType: clean(row.contentType).toLowerCase(),
      fileName: safeFileName(clean(row.fileName)),
      path: clean(row.path),
      itemId: clean(row.itemId),
      proof: clean(row.proof),
      size: Number(row.size)
    };
  }) : [];
  const requiredPrefix = stagedReceiptPrefix(account);
  for (const upload of uploads) {
    if (!upload.path.startsWith(requiredPrefix) || !/^[a-f0-9-]{36}-[a-zA-Z0-9._-]+$/.test(upload.path.slice(requiredPrefix.length))) throw new Error(`A staged ${label} does not belong to this account.`);
    if (!upload.fileName || !allowedReceiptTypes.has(upload.contentType)) throw new Error("Receipts and approval documents must be PDF, JPG, PNG or WebP.");
    if (!Number.isFinite(upload.size) || upload.size <= 0 || upload.size > maxReceiptBytes) throw new Error("Each file must be 10 MB or smaller.");
  }
  return uploads;
}

type ClaimDocumentKind = "receipt" | "supporting_approval";
type PriorAttachment = { item_id: string | null; id: string; storage_path: string; file_name: string; content_type: string | null; document_kind: string | null };

type InputItem = { mode: string; mileage?: Mileage; id: string; categoryId: string; expenseDate: string; merchant: string; description: string; amount: number; quantity?: number | null };

type ClaimApprovalStep = Awaited<ReturnType<typeof resolveExpenseApprovers>>["steps"][number];

async function withPolicyExceptionApprovers(
  account: ConnectAccount,
  steps: ClaimApprovalStep[],
  quotes: ExpensePolicyQuote[]
) {
  const specialUserIds = [...new Set(quotes
    .filter((quote) => quote.excess_amount > 0 && quote.excess_action === "special_approval")
    .map((quote) => quote.special_approver_user_id)
    .filter((userId): userId is string => Boolean(userId)))];
  const newUserIds = specialUserIds.filter((userId) => !steps.some((step) => step.approver_user_id === userId));
  if (!newUserIds.length) return steps;
  if (newUserIds.includes((await expenseIdentity(account)).userId ?? "")) {
    throw new Error("A policy exception approver cannot approve their own reimbursement claim. Update the Finance policy.");
  }
  const [profiles, links] = await Promise.all([
    db().from("profiles").select("id,full_name,is_active").eq("company_id", account.companyId).in("id", newUserIds),
    db().from("hr_user_person_links").select("user_id,person_id,status").eq("company_id", account.companyId).in("user_id", newUserIds)
  ]);
  if (profiles.error) throw new Error(profiles.error.message);
  if (links.error) throw new Error(links.error.message);
  const profileByUser = new Map((profiles.data ?? []).map((profile) => [profile.id, profile]));
  const personByUser = new Map((links.data ?? []).filter((link) => link.status === "active").map((link) => [link.user_id, link.person_id]));
  const exceptionSteps = newUserIds.map((userId) => {
    const profile = profileByUser.get(userId);
    const personId = personByUser.get(userId);
    if (!profile?.is_active || !personId) {
      throw new Error("A Finance policy exception approver does not have an active One/People identity.");
    }
    return {
      step_order: 0,
      step_name: "Business policy exception approval",
      approver_user_id: userId,
      approver_person_id: personId,
      approver_name: profile.full_name || "Policy exception approver",
      route_id: null,
      resolved_via: "policy_exception" as const,
      original_approver_person_id: null,
      fallback_reason: "Claim exceeds the configured Finance policy limit",
      stage_code: "policy_exception" as const
    } satisfies ClaimApprovalStep;
  });
  const financeIndex = steps.findIndex((step) => step.stage_code === "finance");
  if (financeIndex < 0) throw new Error("A final Finance approval step is required before Payment Processing.");
  return [
    ...steps.slice(0, financeIndex),
    ...exceptionSteps,
    ...steps.slice(financeIndex)
  ].map((step, index) => ({ ...step, step_order: index + 1 }));
}

async function quotePolicy(account: ConnectAccount, items: Pick<InputItem, "id" | "categoryId" | "expenseDate" | "amount" | "quantity">[], claimId?: string) {
  const identity = await expenseIdentity(account);
  if (claimId) {
    const own = await db().from("hr_expense_claims").select("id").eq("company_id", account.companyId).eq("claimant_person_id", identity.personId).eq("id", claimId).maybeSingle();
    if (own.error || !own.data) throw new Error("Your claim was not found.");
  }
  const result = await db().rpc("finance_quote_reimbursement", {
    p_company: account.companyId, p_person: identity.personId, p_claim: claimId || null,
    p_items: items.map(item => ({ id: item.id, category_id: item.categoryId, expense_date: item.expenseDate, amount: item.amount, quantity: item.quantity || null }))
  });
  if (result.error) throw new Error(result.error.message);
  return (result.data ?? []) as ExpensePolicyQuote[];
}

async function submitPreRequest(form: FormData, account: ConnectAccount) {
  const purposeCode = clean(form.get("purposeCode"));
  const notes = clean(form.get("notes"));
  const tripFrom = clean(form.get("tripFrom")) || null;
  const tripTo = clean(form.get("tripTo")) || null;
  const estimatedRaw = clean(form.get("estimatedAmount"));
  const estimatedAmount = estimatedRaw ? Number(estimatedRaw) : null;
  let visitStationIds: string[] = [];
  try {
    const parsed = JSON.parse(clean(form.get("visitStationIds")) || "[]") as unknown;
    visitStationIds = Array.isArray(parsed) ? parsed.map((id) => clean(id)).filter(Boolean) : [];
  } catch {
    throw new Error("Select at least one visiting station or location.");
  }
  const expectedExpenses = normalizeExpectedExpenses(JSON.parse(clean(form.get("expectedExpenses")) || "{}"));
  const allowedHeads = await activeExpenseCategories(account);
  validateRequestExpenseAmounts(expectedExpenses, allowedHeads);
  const breakdownTotal = sumExpectedExpenses(expectedExpenses);

  if (!isExpensePurposeCode(purposeCode)) throw new Error("Select a visit purpose.");
  const purpose = purposeCode === "other"
    ? (notes.trim() || "Other")
    : purposeLabel(purposeCode);
  if (purposeCode === "other" && notes.trim().length < 3) {
    throw new Error("Remarks are required when purpose is Other.");
  }
  if (notes.length > 1000) throw new Error("Remarks must be 1000 characters or fewer.");
  if (tripFrom && tripTo && tripTo < tripFrom) throw new Error("Visit end date cannot be before its start date.");
  if (estimatedAmount == null || !Number.isFinite(estimatedAmount) || estimatedAmount <= 0) {
    throw new Error("Enter a total estimated amount greater than zero.");
  }
  if (Math.abs(estimatedAmount - breakdownTotal) > 0.01) {
    throw new Error("Total estimated amount must match the expected expense breakdown.");
  }
  if (!visitStationIds.length) throw new Error("Select at least one visiting station or location.");
  if ([...new Set(visitStationIds)].length !== visitStationIds.length) {
    throw new Error("Remove duplicate stations from the visit list.");
  }

  const stationsCheck = await db().from("stations")
    .select("id")
    .eq("company_id", account.companyId)
    .eq("is_active", true)
    .or("hide_from_location_list.is.null,hide_from_location_list.eq.false")
    .in("id", visitStationIds);
  if (stationsCheck.error) throw new Error(stationsCheck.error.message);
  if ((stationsCheck.data ?? []).length !== visitStationIds.length) {
    throw new Error("One or more selected stations are inactive or invalid.");
  }

  const direct = await isDirectExpenseRequester(account);
  if (direct.direct) {
    const requestId = randomUUID();
    const requestNo = `ERR-${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()).replaceAll("-", "")}-${requestId.replaceAll("-", "").slice(0, 8).toUpperCase()}`;
    const insert = await db().from("hr_expense_claim_requests").insert({
      id: requestId,
      company_id: account.companyId,
      request_no: requestNo,
      worker_type: direct.identity.workerType,
      employee_id: direct.identity.workerType === "employee" ? direct.identity.workerId : null,
      contractor_id: direct.identity.workerType === "contractor" ? direct.identity.workerId : null,
      claimant_person_id: direct.identity.personId,
      claimant_user_id: direct.identity.userId,
      assignment_id: direct.identity.assignment.id,
      location_id: direct.identity.assignment.location_id,
      designation_id: direct.identity.assignment.designation_id,
      purpose,
      purpose_code: purposeCode,
      estimated_amount: estimatedAmount,
      trip_from: tripFrom,
      trip_to: tripTo,
      notes: notes || null,
      visit_station_ids: visitStationIds,
      expected_expenses: expectedExpenses,
      status: "approved",
      decided_by: direct.identity.userId,
      decided_at: new Date().toISOString(),
      decision_note: "Auto-approved for managing partner / top-level assignment."
    }).select("id").single();
    if (insert.error) throw new Error(insert.error.message);
    return NextResponse.json({
      ok: true,
      requestId,
      notice: "Request approved. You can submit the claim with receipts."
    });
  }

  const { identity, assignees } = await resolveExpenseClaimRequestAssignees(account);
  const requestId = randomUUID();
  const rpc = await db().rpc("hr_submit_expense_claim_request", {
    p_company_id: account.companyId,
    p_request_id: requestId,
    p_worker_type: identity.workerType,
    p_worker_id: identity.workerId,
    p_claimant_person_id: identity.personId,
    p_claimant_user_id: identity.userId,
    p_assignment_id: identity.assignment.id,
    p_location_id: identity.assignment.location_id,
    p_designation_id: identity.assignment.designation_id,
    p_purpose: purpose,
    p_estimated_amount: estimatedAmount,
    p_trip_from: tripFrom,
    p_trip_to: tripTo,
    p_notes: notes || null,
    p_assignees: assignees,
    p_purpose_code: purposeCode,
    p_visit_station_ids: visitStationIds,
    p_expected_expenses: expectedExpenses
  });
  if (rpc.error) throw new Error(rpc.error.message);

  const estimateLabel = `Rs ${estimatedAmount.toLocaleString("en-IN")}`;
  // The manager owns the estimate. Finance is notified later by the claim workflow.
  const notifiedAssignees = assignees.filter((assignee) => assignee.assignee_role === "reporting_manager");
  await Promise.all(notifiedAssignees.map((assignee) => notifyExpenseUser({
    companyId: account.companyId,
    claimRequestId: requestId,
    recipientUserId: assignee.approver_user_id,
    eventCode: "REIMBURSEMENT_REQUEST_APPROVAL_REQUIRED",
    title: "Expense request needs approval",
    body: `${account.name ?? "A team member"} requested approval to claim ${estimateLabel} for ${purpose}.`,
    emailSubject: `Expense request · ${account.name ?? "Team member"}`,
    emailBody: `${account.name ?? "A team member"} requested permission to submit an expense claim for ${purpose} (estimate Rs ${estimatedAmount.toLocaleString("en-IN")}). Open DropX One or People Approval Inbox to approve or reject.`,
    route: "approvals"
  })));

  return NextResponse.json({
    ok: true,
    requestId,
    notice: "Request submitted for approval."
  });
}

async function submitClaim(form: FormData, account: ConnectAccount) {
  const uploadedPaths: string[] = [];
  const stagedPaths: string[] = [];
  let priorAttachments: PriorAttachment[] = [];
  let claimId = "";
  let isResubmit = false;
  let committed = false;
  let saveStarted = false;
  try {
    const payout = await expensePayoutReadiness(account);
    if (!payout.ready) throw new Error(payout.message ?? "Complete your payout details before submitting.");
    const existingClaimId = clean(form.get("claimId"));
    isResubmit = Boolean(existingClaimId);
    const claimRequestId = clean(form.get("claimRequestId"));
    const purpose = clean(form.get("purpose"));
    const tripFrom = clean(form.get("tripFrom")) || null;
    const tripTo = clean(form.get("tripTo")) || null;
    const rawItems = JSON.parse(clean(form.get("items")) || "[]") as Array<Record<string, unknown>>;
    if (!isResubmit && !claimRequestId) throw new Error("Select an approved reimbursement request before submitting a claim.");
    if (purpose.length < 3 || purpose.length > 500) throw new Error("Enter a purpose between 3 and 500 characters.");
    if (tripFrom && tripTo && tripTo < tripFrom) throw new Error("Trip end date cannot be before its start date.");
    if (!rawItems.length || rawItems.length > 50) throw new Error("Add between 1 and 50 expense lines.");
    const items: InputItem[] = rawItems.map((item) => {
      const mode = clean(item.mode);
      const mileage = mode === "bike" || mode === "car" ? calculateMileage(mode,item.opening,item.closing) : undefined;
      return {
        id: clean(item.id) || randomUUID(), mode, mileage,
        categoryId: clean(item.categoryId), expenseDate: clean(item.expenseDate),
        merchant: mileage ? mileageLabel(mileage) : clean(item.merchant).slice(0,160),
        description: clean(item.description).slice(0,500),
        quantity: mileage?.distance ?? (item.quantity ? Number(item.quantity) : null),
        amount: mileage?.amount ?? Number(item.amount)
      };
    });
    validateDays(items,tripFrom,tripTo);
    const lines = new Map(items.map(i => [i.id,i]));
    if (lines.size !== items.length || items.some(i => !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(i.id))) throw new Error("Reload and check the expense lines.");

    const receiptFiles: File[] = [];
    for (const entry of form.getAll("receipts")) {
      if (entry instanceof File && entry.size > 0) receiptFiles.push(entry);
    }
    for (const item of items) {
      const legacy = form.get(`receipt:${item.id}`);
      if (legacy instanceof File && legacy.size > 0) receiptFiles.push(legacy);
    }
    for (const receipt of receiptFiles) {
      if (receipt.size > maxReceiptBytes) throw new Error("Each receipt must be 10 MB or smaller.");
      if (!allowedReceiptTypes.has(receipt.type)) {
        throw new Error("Receipts must be PDF, JPG, PNG or WebP.");
      }
    }

    const stagedReceipts = stagedUploads(form.get("uploadedReceipts"), account, "receipt");
    const stagedSupporting = stagedUploads(form.get("uploadedSupportingDocuments"), account, "approval document");
    // A returned claim keeps the documents already on it unless the claimant chooses to replace them.
    const keepExistingDocuments = isResubmit && clean(form.get("keepExistingDocuments")) === "1";
    const daily = stagedReceipts.filter(file => file.itemId);
    const extra = stagedReceipts.filter(file => !file.itemId);
    if (new Set([...stagedReceipts,...stagedSupporting].map(f => f.path)).size !== stagedReceipts.length + stagedSupporting.length)
      throw new Error("A file cannot be assigned twice.");
    if (daily.length > 100 || receiptFiles.length + extra.length > 20) throw new Error("Attach up to 100 line files and 20 general receipts.");
    for (const file of daily) {
      const line = lines.get(file.itemId!);
      if (!line || !validProofTarget(file.proof || "", !!line.mileage)) throw new Error("Check which expense each file belongs to.");
      if (file.proof !== "bill" && !file.contentType.startsWith("image/")) throw new Error("Odometer photos must be images.");
    }
    if (stagedSupporting.length > 10) throw new Error("Attach no more than 10 approval documents.");

    for (const item of items) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(item.expenseDate) || Number.isNaN(Date.parse(item.expenseDate))) throw new Error("Every expense line needs a valid date.");
      if (item.description.length < 3) throw new Error("Every expense line needs a description.");
      if (!Number.isFinite(item.amount) || item.amount <= 0) throw new Error("Every expense line needs a valid positive amount.");
      if (item.quantity != null && (!Number.isFinite(item.quantity) || item.quantity <= 0)) throw new Error("Enter a valid distance or number of days for every expense line that needs one.");
    }

    const total = items.reduce((sum, item) => sum + item.amount, 0);
    const approval = await resolveExpenseApprovers(account, total);
    // A claim is raised after the expense. A future date is a typing error that would also reserve the wrong day's allowance.
    if (items.some((item) => item.expenseDate > approval.identity.today)) {
      throw new Error("An expense date cannot be in the future. Correct the date on each expense line.");
    }
    const categories = await expenseCategoriesForPolicy(account, approval.policy.id);
    const canUseCar = items.some(i => i.mode === "car") && await carAllowed(account.companyId, approval.identity);
    for (const item of items) {
      const code = categories.find(c => c.id === item.categoryId)?.code;
      validateTravelMode(code || "",item.mode,canUseCar);
      if (code === "FOOD") item.quantity = 1;
    }
    const policyQuote = await quotePolicy(account, items, existingClaimId || undefined);
    if (policyQuote.some(line => line.expense_allowed === false)) throw new Error("This expense head is not eligible for your designation under the Finance policy.");
    if (policyQuote.some(line => line.quantity_required)) throw new Error("Enter distance in kilometres for mileage expenses.");
    if (policyQuote.reduce((sum, line) => sum + Number(line.eligible_amount), 0) <= 0) throw new Error("The daily policy allowance is already used. No payable amount remains for this claim.");
    const quoteById = new Map(policyQuote.map(line => [line.id, line]));
    approval.steps = await withPolicyExceptionApprovers(account, approval.steps, policyQuote);
    const categoryById = new Map(categories.map((category) => [category.id, category]));
    const dailyTotals = new Map<string, number>();
    for (const item of items) {
      const quote = quoteById.get(item.id);
      if (!quote) throw new Error("Finance could not check all expense lines. Please retry.");
      if (item.mileage) quote.mileage = item.mileage;
    }
    for (const item of items) {
      const category = categoryById.get(item.categoryId);
      if (!category) throw new Error("This expense category is not allowed by the matching reimbursement policy.");
      if (!quoteById.get(item.id)?.rule_id && category.per_item_limit != null && item.amount > Number(category.per_item_limit)) throw new Error(`${category.name} exceeds the configured per-item limit.`);
      const dayKey = `${item.categoryId}:${item.expenseDate}`;
      dailyTotals.set(dayKey, (dailyTotals.get(dayKey) ?? 0) + item.amount);
      if (!quoteById.get(item.id)?.rule_id && category.per_day_limit != null && Number(dailyTotals.get(dayKey)) > Number(category.per_day_limit)) throw new Error(`${category.name} exceeds the configured daily limit.`);
    }

    claimId = existingClaimId || randomUUID();
    let linkedRequestId = claimRequestId;
    let approvedRequest: (ApprovedExpenseRequest & { id: string }) | null = null;
    if (isResubmit) {
      const workerColumn = approval.identity.workerType === "employee" ? "employee_id" : "contractor_id";
      const [claim, attachments] = await Promise.all([
        db().from("hr_expense_claims").select(`id,status,claim_request_id,${workerColumn}`).eq("company_id", account.companyId).eq("id", claimId).eq(workerColumn, account.id).maybeSingle(),
        db().from("hr_expense_attachments").select("id,item_id,storage_path,file_name,content_type,document_kind").eq("company_id", account.companyId).eq("claim_id", claimId)
      ]);
      if (claim.error || !claim.data || claim.data.status !== "returned") throw new Error(claim.error?.message ?? "Only your returned reimbursement can be resubmitted.");
      if (attachments.error) throw new Error(attachments.error.message);
      priorAttachments = attachments.data ?? [];
      linkedRequestId = claim.data.claim_request_id ?? linkedRequestId;
      if (!linkedRequestId) throw new Error("The approved reimbursement request linked to this claim was not found.");
      const request = await db().from("hr_expense_claim_requests")
        .select("id,status,consumed_claim_id,estimated_amount,expected_expenses,decided_by,decided_at")
        .eq("company_id", account.companyId)
        .eq("id", linkedRequestId)
        .eq(workerColumn, account.id)
        .maybeSingle();
      if (request.error || !request.data) throw new Error(request.error?.message ?? "Approved reimbursement request was not found.");
      if (request.data.status !== "approved") throw new Error("Only an approved reimbursement request can be claimed.");
      if (request.data.consumed_claim_id && request.data.consumed_claim_id !== claimId) throw new Error("This request belongs to another claim.");
      approvedRequest = request.data;
    } else {
      const workerColumn = approval.identity.workerType === "employee" ? "employee_id" : "contractor_id";
      const request = await db().from("hr_expense_claim_requests")
        .select("id,status,consumed_claim_id,purpose,trip_from,trip_to,estimated_amount,expected_expenses,decided_by,decided_at")
        .eq("company_id", account.companyId)
        .eq("id", linkedRequestId)
        .eq(workerColumn, account.id)
        .maybeSingle();
      if (request.error || !request.data) throw new Error(request.error?.message ?? "Approved reimbursement request was not found.");
      if (request.data.status !== "approved") throw new Error("Only an approved reimbursement request can be claimed.");
      if (request.data.consumed_claim_id) throw new Error("This request already has a claim.");
      approvedRequest = request.data;
    }

    const carryForward = carryForwardApprovedExpenseRequest(approval.steps, approvedRequest, items);
    if (carryForward?.applied) approval.steps = carryForward.steps;

    const removedIds = new Set<string>(JSON.parse(clean(form.get("removedDocuments")) || "[]"));
    const retainedAttachments = priorAttachments.filter(file => keepExistingDocuments && !removedIds.has(file.id)
      && (!file.item_id || (lines.has(file.item_id) && validProofTarget(proofKind(file.file_name), !!lines.get(file.item_id)?.mileage))));
    const replacedAttachments = priorAttachments.filter(file => !retainedAttachments.includes(file));
    const generalProof = extra.length || receiptFiles.length || retainedAttachments.some(a => !a.item_id && a.document_kind === "receipt");
    for (const item of items) {
      const category = categoryById.get(item.categoryId)!;
      const hasBill = daily.some(f => f.itemId === item.id && f.proof === "bill") ||
        retainedAttachments.some(a => a.item_id === item.id && proofKind(a.file_name) === "bill");
      if (category.code === "FOOD" && !hasBill) throw new Error(`Attach the food bill for ${item.expenseDate} on that entry.`);
      if (!item.mileage && category.receipt_required && item.amount >= Number(category.receipt_threshold ?? 0) && !hasBill && !generalProof)
        throw new Error(`Attach a bill for ${category.name} on ${item.expenseDate}.`);
    }
    const newDocuments: Array<{ item_id: string | null; kind: ClaimDocumentKind; file_name: string; path: string; size: number }> = [];
    // One file per link, converted individually so a bad file never hides another receipt.
    async function saveFile(bytes: Uint8Array, fileName: string, contentType: string, kind: ClaimDocumentKind, itemId?: string, proof?: string) {
      const label = proof === "opening" ? "Opening" : proof === "closing" ? "Closing" : "Bill";
      const title = itemId ? label + "-" + lines.get(itemId)!.expenseDate : kind === "receipt" ? "Receipt" : "Approval";
      const pdf = await mergeExpenseReceiptsToPdf([{bytes,fileName:safeFileName(fileName),contentType}]);
      if (pdf.byteLength > 25 * 1024 * 1024) throw new Error("The converted bill is too large. Please use a smaller file.");
      const path = `${account.companyId}/${claimId}/daily/${randomUUID()}.pdf`;
      const upload = await db().storage.from("hr-expense-receipts").upload(path,pdf,{contentType:"application/pdf",upsert:false});
      if (upload.error) throw new Error("Document upload failed. Retry submission.");
      uploadedPaths.push(path);
      newDocuments.push({item_id:itemId || null,kind,file_name:title + "-" + (newDocuments.length+1) + ".pdf",path,size:pdf.byteLength});
    }
    for (const file of receiptFiles) await saveFile(new Uint8Array(await file.arrayBuffer()),file.name,file.type,"receipt");
    for (const file of [...stagedReceipts, ...stagedSupporting]) {
      stagedPaths.push(file.path);
      const download = await db().storage.from("hr-expense-receipts").download(file.path);
      if (download.error || !download.data || download.data.size !== file.size || download.data.size > maxReceiptBytes)
        throw new Error(`Unable to verify ${file.fileName}. Upload the file again.`);
      const bytes = new Uint8Array(await download.data.arrayBuffer());
      const photo = file.proof === "opening" || file.proof === "closing";
      if (photo && !(bytes[0] === 255 && bytes[1] === 216 || bytes[0] === 137 && bytes[1] === 80))
        throw new Error("Use a JPG or PNG odometer photo.");
      await saveFile(bytes,file.fileName,file.contentType,stagedSupporting.includes(file) ? "supporting_approval" : "receipt",file.itemId,file.proof);
    }

    const commonRpc = {
      p_company_id: account.companyId,
      p_claim_id: claimId,
      p_worker_type: approval.identity.workerType,
      p_worker_id: approval.identity.workerId,
      p_policy_id: approval.policy.id,
      p_payment_head_id: approval.policy.payment_head_id,
      p_purpose: purpose,
      p_trip_from: tripFrom,
      p_trip_to: tripTo,
      p_items: items.map((item, index) => ({
        id: item.id,
        category_id: item.categoryId,
        expense_date: item.expenseDate,
        merchant: item.merchant,
        description: item.description,
        amount: item.amount,
        quantity: item.quantity,
        finance_policy_snapshot: quoteById.get(item.id) ?? null,
        sort_order: (index + 1) * 10
      })),
      p_steps: approval.steps
    };
    saveStarted = true;
    const rpc = await db().rpc("hr_save_expense_with_documents", {
      payload: { ...commonRpc,
        p_claimant_person_id: approval.identity.personId,
        p_claimant_user_id: approval.identity.userId,
        p_assignment_id: approval.identity.assignment.id,
        p_location_id: approval.identity.assignment.location_id,
        p_designation_id: approval.identity.assignment.designation_id,
        p_claim_request_id: linkedRequestId
      }, resubmitting: isResubmit, documents: newDocuments, retained_ids: retainedAttachments.map(a => a.id)
    });
    if (rpc.error) {
      // Only remove saved PDFs on a definite database rollback, never after a lost response.
      if (/^[A-Z0-9]{5}$/.test(rpc.error.code)) saveStarted = false;
      throw new Error(rpc.error.message);
    }
    committed = true;
    uploadedPaths.length = 0;
    if (carryForward?.applied) {
      const auditEvent = await db().from("hr_expense_events").insert({
        company_id: account.companyId,
        claim_id: claimId,
        event_type: "manager_approval_carried_forward",
        from_status: "pending_approval",
        to_status: "pending_approval",
        actor_user_id: carryForward.approvedByUserId,
        comments: "Manager approval satisfied by the higher-manager approval recorded on the linked expense request.",
        metadata: {
          claim_request_id: linkedRequestId,
          source_approver_user_id: carryForward.approvedByUserId,
          source_approved_at: carryForward.approvedAt,
          skipped_manager_count: carryForward.skippedManagerCount,
          guard: "within_approved_total_and_expense_breakdown"
        }
      });
      if (auditEvent.error) throw new Error(auditEvent.error.message);
    }

    if (replacedAttachments.length) await db().storage.from("hr-expense-receipts").remove(replacedAttachments.map(a => a.storage_path));
    if (stagedPaths.length) await db().storage.from("hr-expense-receipts").remove(stagedPaths);

    // The submitted route already includes any configured policy-exception approver and always ends in Finance.
    const pendingSteps = await db().from("hr_expense_approval_steps").select("approver_user_id,step_order")
      .eq("company_id", account.companyId).eq("claim_id", claimId).eq("status", "pending").order("step_order");
    if (pendingSteps.error) throw new Error(pendingSteps.error.message);
    const firstApprover = pendingSteps.data?.[0];
    if (!firstApprover) throw new Error("No approval step is configured.");
    const notification = await notifyExpenseUser({
      companyId: account.companyId,
      claimId,
      recipientUserId: firstApprover.approver_user_id,
      eventCode: "REIMBURSEMENT_APPROVAL_REQUIRED",
      title: "Expense claim needs approval",
      body: `${account.name ?? "A team member"} submitted Rs ${total.toLocaleString("en-IN")} for ${purpose}.`,
      emailSubject: `Expense claim approval · ${account.name ?? "Team member"}`,
      emailBody: `${account.name ?? "A team member"} submitted an expense claim for Rs ${total.toLocaleString("en-IN")} (${purpose}). Open DropX One or People Approval Inbox to review it.`,
      route: "approvals"
    });
    return NextResponse.json({
      ok: true,
      claimId,
      notice: `Claim ${isResubmit ? "resubmitted" : "submitted"} through ${approval.policy.name}.${notification.status === "failed" ? ` Email warning: ${notification.error}` : ""}`
    });
  } catch (error) {
    if (committed) return NextResponse.json({ok:true,claimId,notice:"Claim saved. Follow-up notification could not be confirmed. Check claim history."});
    if (!saveStarted && uploadedPaths.length) await db().storage.from("hr-expense-receipts").remove(uploadedPaths);
    if (stagedPaths.length) await db().storage.from("hr-expense-receipts").remove(stagedPaths);
    throw error;
  }
}

async function carryForwardExistingClaim(form: FormData, account: ConnectAccount) {
  if (!await hasOrganizationExpenseVisibility(account)) {
    throw new Error("Only an organisation-level approver can reconcile a prior higher-manager approval.");
  }
  const claimId = clean(form.get("claimId"));
  if (!claimId) throw new Error("Select a reimbursement claim.");

  const claimResult = await db().from("hr_expense_claims")
    .select("id,claim_no,claim_request_id,status,current_step,total_claimed,hr_expense_items(category_id,amount),hr_expense_approval_steps(id,step_order,step_name,stage_code,approver_user_id,status)")
    .eq("company_id", account.companyId).eq("id", claimId).maybeSingle();
  if (claimResult.error || !claimResult.data) throw new Error(claimResult.error?.message ?? "Reimbursement claim was not found.");
  const claim = claimResult.data;
  if (claim.status !== "pending_approval") throw new Error("Only a pending reimbursement claim can be reconciled.");
  if (!claim.claim_request_id) throw new Error("This claim is not linked to an approved expense request.");

  const requestResult = await db().from("hr_expense_claim_requests")
    .select("id,status,decided_by,decided_at,estimated_amount,expected_expenses")
    .eq("company_id", account.companyId).eq("id", claim.claim_request_id).maybeSingle();
  if (requestResult.error || !requestResult.data) throw new Error(requestResult.error?.message ?? "The linked expense request was not found.");

  const storedSteps = [...(claim.hr_expense_approval_steps ?? [])].sort((left, right) => left.step_order - right.step_order);
  const carryForward = carryForwardApprovedExpenseRequest(
    storedSteps,
    requestResult.data,
    (claim.hr_expense_items ?? []).map((item) => ({ categoryId: item.category_id, amount: Number(item.amount) }))
  );
  if (!carryForward.applied || !carryForward.approvedByUserId) {
    throw new Error(`The prior approval cannot be carried forward (${carryForward.reason.replaceAll("_", " ")}).`);
  }

  const approvedThroughOrder = Math.max(...storedSteps
    .filter((step) => step.stage_code === "manager" && step.approver_user_id === carryForward.approvedByUserId)
    .map((step) => step.step_order));
  const skippedIds = storedSteps
    .filter((step) => step.stage_code === "manager" && step.step_order <= approvedThroughOrder && ["pending", "waiting"].includes(step.status))
    .map((step) => step.id);
  const nextStep = storedSteps.find((step) => step.step_order > approvedThroughOrder && ["pending", "waiting"].includes(step.status));
  if (!nextStep) throw new Error("A remaining Finance or policy-exception step is required.");
  if (!skippedIds.length && claim.current_step === nextStep.step_order && nextStep.status === "pending") {
    return NextResponse.json({
      ok: true,
      alreadyReconciled: true,
      claimId,
      claimNo: claim.claim_no,
      skippedManagerCount: carryForward.skippedManagerCount,
      currentStep: nextStep.step_order,
      currentStage: nextStep.stage_code
    });
  }

  const activate = await db().from("hr_expense_approval_steps").update({ status: "pending" })
    .eq("company_id", account.companyId).eq("claim_id", claimId).eq("id", nextStep.id).in("status", ["waiting", "pending"]);
  if (activate.error) throw new Error(activate.error.message);
  const skip = await db().from("hr_expense_approval_steps").update({
    status: "skipped",
    decided_by: carryForward.approvedByUserId,
    decided_at: carryForward.approvedAt ?? new Date().toISOString(),
    decision_note: "Satisfied by the higher-manager approval recorded on the linked expense request."
  }).eq("company_id", account.companyId).eq("claim_id", claimId).in("id", skippedIds);
  if (skip.error) throw new Error(skip.error.message);
  const advance = await db().from("hr_expense_claims").update({ current_step: nextStep.step_order, updated_at: new Date().toISOString() })
    .eq("company_id", account.companyId).eq("id", claimId).eq("status", "pending_approval");
  if (advance.error) throw new Error(advance.error.message);

  const auditEvent = await db().from("hr_expense_events").insert({
    company_id: account.companyId,
    claim_id: claimId,
    event_type: "manager_approval_carried_forward",
    from_status: "pending_approval",
    to_status: "pending_approval",
    actor_user_id: carryForward.approvedByUserId,
    comments: "Manager approval satisfied by the higher-manager approval recorded on the linked expense request.",
    metadata: {
      claim_request_id: claim.claim_request_id,
      source_approver_user_id: carryForward.approvedByUserId,
      source_approved_at: carryForward.approvedAt,
      skipped_manager_count: skippedIds.length,
      next_step_order: nextStep.step_order,
      next_stage_code: nextStep.stage_code,
      guard: "within_approved_total_and_expense_breakdown"
    }
  });
  if (auditEvent.error) throw new Error(auditEvent.error.message);

  return NextResponse.json({
    ok: true,
    claimId,
    claimNo: claim.claim_no,
    skippedManagerCount: skippedIds.length,
    currentStep: nextStep.step_order,
    currentStage: nextStep.stage_code
  });
}

export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const kind = clean(form.get("kind")).toLowerCase() || "claim";
    const account = await selectedAccount(
      request,
      { accountId: form.get("accountId"), profileType: form.get("profileType") },
      kind === "carry_forward_request_approval"
    );
    if (kind === "carry_forward_request_approval") return await carryForwardExistingClaim(form, account);
    if (kind === "prepare_receipt_uploads") return await prepareReceiptUploads(form, account);
    if (kind === "discard_staged_receipts") return await discardStagedReceipts(form, account);
    if (kind === "policy_quote") {
      const items = JSON.parse(clean(form.get("items")) || "[]");
      if (!Array.isArray(items) || items.length > 50) throw new Error("Invalid expense lines.");
      return NextResponse.json({ quotes: await quotePolicy(account, items, clean(form.get("claimId")) || undefined) }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (kind === "pre_request") return await submitPreRequest(form, account);
    return await submitClaim(form, account);
  } catch (error) {
    return NextResponse.json({ error: userFacingError(error, "Unable to submit reimbursement.") }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const kind = clean(body.kind).toLowerCase() || "claim";
    const action = clean(body.action).toLowerCase();
    const note = clean(body.note);

    if (action === "withdrawn") {
      const account = await selectedAccount(request, body, false);
      const actorUserId = await resolveConnectActorUserId(account);
      if (!actorUserId) throw new Error("Your One account is not linked to a People login.");

      if (kind === "pre_request") {
        const requestId = clean(body.requestId);
        if (!requestId) throw new Error("Select the reimbursement request to withdraw.");
        const result = await db().rpc("hr_withdraw_expense_claim_request", {
          p_company_id: account.companyId,
          p_request_id: requestId,
          p_actor_user_id: actorUserId,
          p_note: note || null
        });
        if (result.error) throw new Error(result.error.message);
        await dismissExpenseApprovalNotifications({ companyId: account.companyId, claimRequestId: requestId });
        return NextResponse.json({ ok: true, notice: "Reimbursement request withdrawn." });
      }

      const claimId = clean(body.claimId);
      if (!claimId) throw new Error("Select the reimbursement claim to withdraw.");
      const result = await db().rpc("hr_withdraw_expense_claim", {
        p_company_id: account.companyId,
        p_claim_id: claimId,
        p_actor_user_id: actorUserId,
        p_note: note || null
      });
      if (result.error) throw new Error(result.error.message);
      const withdrawn = Array.isArray(result.data) ? result.data[0] : result.data;
      const storagePaths = Array.isArray(withdrawn?.storage_paths)
        ? withdrawn.storage_paths.map((path: unknown) => String(path || "").trim()).filter(Boolean)
        : [];
      if (storagePaths.length) {
        await db().storage.from("hr-expense-receipts").remove(storagePaths);
      }
      await dismissExpenseApprovalNotifications({ companyId: account.companyId, claimId });
      return NextResponse.json({ ok: true, notice: "Reimbursement claim withdrawn. Receipt files were removed." });
    }

    const account = await selectedAccount(request, body, true);
    const approverUserId = await resolveConnectActorUserId(account);
    if (!approverUserId) throw new Error("Your One account is not linked to a People approver login.");

    if (kind === "claim" && action === "adjust_item") {
      const claimId = clean(body.claimId);
      const itemId = clean(body.itemId);
      const amount = typeof body.amount === "number" ? body.amount : Number(clean(body.amount) || NaN);
      if (!claimId || !itemId) throw new Error("Select the expense line to adjust.");
      if (!Number.isFinite(amount) || amount < 0) throw new Error("Enter a valid payable amount.");
      if (note.length < 3) throw new Error("Record why the payable amount is being changed.");
      const result = await db().rpc("hr_finance_adjust_expense_item", {
        p_company_id: account.companyId,
        p_claim_id: claimId,
        p_item_id: itemId,
        p_actor_user_id: approverUserId,
        p_amount: Math.round(amount * 100) / 100,
        p_note: note
      });
      if (result.error) throw new Error(result.error.message);
      const adjusted = (result.data ?? {}) as { payable?: number; claim_payable_total?: number };
      return NextResponse.json({
        ok: true,
        notice: `Payable amount updated to Rs ${Number(adjusted.payable ?? amount).toLocaleString("en-IN")}. Claim payable is now Rs ${Number(adjusted.claim_payable_total ?? 0).toLocaleString("en-IN")}.`
      });
    }

    if (kind === "pre_request") {
      const requestId = clean(body.requestId);
      if (!requestId || !["approved", "rejected"].includes(action)) throw new Error("Select a valid reimbursement request decision.");
      const result = await db().rpc("hr_decide_expense_claim_request", {
        p_company_id: account.companyId,
        p_request_id: requestId,
        p_actor_user_id: approverUserId,
        p_action: action,
        p_note: note || null
      });
      if (result.error) throw new Error(result.error.message);
      await dismissExpenseApprovalNotifications({ companyId: account.companyId, claimRequestId: requestId });
      const requestRow = await db().from("hr_expense_claim_requests")
        .select("request_no,purpose,estimated_amount,claimant_user_id")
        .eq("company_id", account.companyId)
        .eq("id", requestId)
        .single();
      if (requestRow.error) throw new Error(requestRow.error.message);
      await notifyExpenseUser({
        companyId: account.companyId,
        claimRequestId: requestId,
        recipientUserId: requestRow.data.claimant_user_id,
        eventCode: `REIMBURSEMENT_REQUEST_${action.toUpperCase()}`,
        title: action === "approved" ? "Reimbursement request approved" : "Reimbursement request rejected",
        body: action === "approved"
          ? `${requestRow.data.request_no} is approved. You can now submit your reimbursement claim.`
          : `${requestRow.data.request_no} was rejected.${note ? ` ${note}` : ""}`,
        emailSubject: `Reimbursement request ${action} · ${requestRow.data.request_no}`,
        emailBody: action === "approved"
          ? `${requestRow.data.request_no} for ${requestRow.data.purpose} is approved. Open DropX One Reimbursements to submit your claim with receipts.`
          : `${requestRow.data.request_no} was rejected.${note ? `\n\nReason: ${note}` : ""}`,
        route: "reimbursements"
      });
      return NextResponse.json({ ok: true, notice: `Request ${action}.` });
    }

    const claimId = clean(body.claimId);
    if (!claimId || !["approved", "returned", "rejected"].includes(action)) throw new Error("Select a valid reimbursement decision.");
    const result = await db().rpc("hr_decide_expense_claim", { p_company_id: account.companyId, p_claim_id: claimId, p_actor_user_id: approverUserId, p_action: action, p_note: note || null });
    if (result.error) throw new Error(result.error.message);
    const decision = Array.isArray(result.data) ? result.data[0] : result.data;
    if (!decision?.next_approver_user_id) {
      await dismissExpenseApprovalNotifications({ companyId: account.companyId, claimId });
    }
    const claim = await db().from("hr_expense_claims").select("claim_no,purpose,total_claimed,total_approved,claimant_user_id").eq("company_id", account.companyId).eq("id", claimId).single();
    if (claim.error) throw new Error(claim.error.message);
    // Tell the claimant what will actually be paid when Finance approved less than the bills claimed.
    const approvedTotal = Number(claim.data.total_approved ?? claim.data.total_claimed);
    const payableNote = approvedTotal < Number(claim.data.total_claimed)
      ? ` Payable Rs ${approvedTotal.toLocaleString("en-IN")} of Rs ${Number(claim.data.total_claimed).toLocaleString("en-IN")} claimed.`
      : "";
    const nextUserId = decision?.next_approver_user_id ?? null;
    if (nextUserId) {
      await notifyExpenseUser({ companyId: account.companyId, claimId, recipientUserId: nextUserId, eventCode: "REIMBURSEMENT_APPROVAL_REQUIRED", title: "Reimbursement needs approval", body: `${claim.data.claim_no} is waiting for your approval.`, emailSubject: `Reimbursement approval required · ${claim.data.claim_no}`, emailBody: `${claim.data.claim_no} for Rs ${Number(claim.data.total_claimed).toLocaleString("en-IN")} is waiting for your approval. Open DropX One or People Approval Inbox.`, route: "approvals" });
    }
    await notifyExpenseUser({ companyId: account.companyId, claimId, recipientUserId: claim.data.claimant_user_id, eventCode: `REIMBURSEMENT_${action.toUpperCase()}`, title: action === "approved" ? "Reimbursement updated" : `Reimbursement ${action}`, body: nextUserId ? `${claim.data.claim_no} was approved and moved to the next approver.` : decision?.claim_status === "approved_for_payment" ? `${claim.data.claim_no} is approved and sent to Payments.${payableNote}` : `${claim.data.claim_no} was ${action}.${note ? ` ${note}` : ""}`, emailSubject: `Reimbursement ${action} · ${claim.data.claim_no}`, emailBody: nextUserId ? `${claim.data.claim_no} was approved and has moved to the next approver.` : decision?.claim_status === "approved_for_payment" ? `${claim.data.claim_no} is fully approved and has been sent to Payments.${payableNote} You can track processing and UTR in DropX One.` : `${claim.data.claim_no} was ${action}.${note ? `\n\nReason: ${note}` : ""}` });
    return NextResponse.json({ ok: true, notice: decision?.claim_status === "approved_for_payment" ? "Approved and sent to Payments." : `Claim ${action}.` });
  } catch (error) {
    return NextResponse.json({ error: userFacingError(error, "Unable to update reimbursement.") }, { status: 400 });
  }
}
