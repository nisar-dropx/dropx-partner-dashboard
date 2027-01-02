"use client";

import { byExpenseDay, mileageLabel, proofKind } from "@/lib/expense-day";
import type { ConnectApprovalSection } from "@/lib/connect-approval-links";
import type { PayAdvanceApproval } from "@/lib/connect-pay-advance-approval";
import { ConnectPayAdvanceReview } from "./connect-pay-advance-review";

import { ArrowLeftRight, CalendarClock, CalendarDays, Camera, Check, ChevronDown, ChevronRight, ClipboardCheck, Clock3, DoorOpen, Eye, FileText, Home, LocateFixed, MapPin, MapPinned, Pencil, RotateCcw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ConnectDialog } from "./connect-dialog";
import type { AppAccount } from "./connect-profile-app";
import { ConnectAttachmentViewer } from "./connect-attachment-viewer";
import { TimeOffAttachmentLink, type TimeOffAttachment } from "./time-off-attachment";
import { ConnectReturnedRosterEditor } from "./connect-returned-roster-editor";
import { userFacingError } from "@/lib/user-facing-error";
import { useKeepAliveRefresh } from "@/lib/use-keep-alive-refresh";
import { expensePolicyMessage, expensePolicyRule, type ExpensePolicyQuote } from "@/lib/reimbursement-policy";
import { EXPECTED_EXPENSE_KEYS, sumExpectedExpenses, type ExpectedExpenses } from "@/lib/expense-request-form";
import { regularizationWorkHoursLabel } from "@/lib/regularization-input";
import type { PreviousReturn } from "@/lib/approval-return-history";

type ApprovalJourney = {
  submittedAt: string | null;
  submittedBy: string;
  currentStep: string;
  approvedCount: number;
  totalSteps: number;
  steps: Array<{
    id: string;
    order: number;
    label: string;
    status: string;
    actorName: string | null;
    actedAt: string | null;
    note: string | null;
  }>;
};

type ExpenseItem = {
  id: string;
  expense_date: string;
  amount: number;
  merchant?: string | null;
  description?: string | null;
  quantity?: number | null;
  approved_amount?: number | null;
  reviewer_note?: string | null;
  finance_policy_snapshot?: ExpensePolicyQuote | null;
  hr_expense_categories?: { name: string } | Array<{ name: string }> | null;
};

type Attachment = { content_type?: string | null; id: string; item_id?: string | null; file_name: string; document_kind?: "receipt" | "supporting_approval" | null; url?: string | null };

type ReimbursementApproval = {
  id: string;
  step_name: string;
  stage_code?: "manager" | "policy_exception" | "finance" | null;
  claim: {
    id: string;
    claim_no: string;
    purpose: string;
    total_claimed: number;
    trip_from?: string | null;
    trip_to?: string | null;
    submitted_at?: string | null;
    requesterName: string;
    requesterCode: string;
    visitStations?: string[];
    requestNote?: string | null;
    hr_expense_items?: ExpenseItem[];
    attachments?: Attachment[];
  };
  journey?: ApprovalJourney;
  previousReturn?: PreviousReturn | null;
};

type ReimbursementOversightSummary = {
  id: string;
  claim_no: string;
  purpose: string;
  total_claimed: number;
  total_approved?: number | null;
  status: string;
  submitted_at?: string | null;
  requesterName: string;
  requesterCode: string;
};

type PreRequestOversightSummary = {
  id: string;
  request_no: string;
  purpose: string;
  estimated_amount?: number | null;
  status: string;
  created_at: string;
  requesterName: string;
  requesterCode: string;
};

type PaymentApproval = {
  id: string;
  requestNo: string;
  locationCode: string | null;
  paymentHeadName: string;
  amount: number | null;
  amountRequested: number | null;
  requesterName: string | null;
  remarks: string | null;
  createdAt: string;
  attachmentCount: number;
};

type ReimbursementOversightDetail = ReimbursementOversightSummary & {
  trip_from?: string | null;
  trip_to?: string | null;
  visitStations?: string[];
  requestNote?: string | null;
  items: ExpenseItem[];
  attachments: Attachment[];
  steps: Array<{ id: string; step_order: number; step_name: string; stage_code?: string | null; status: string; decision_note?: string | null; decided_at?: string | null; approver_name: string }>;
};

type PreRequestApproval = {
  id: string;
  request_id: string;
  assignee_role: string;
  request: {
    id: string;
    request_no: string;
    purpose: string;
    estimated_amount?: number | null;
    trip_from?: string | null;
    trip_to?: string | null;
    notes?: string | null;
    expected_expenses?: ExpectedExpenses | null;
    created_at: string;
    requesterName: string;
    requesterCode: string;
  };
  journey?: ApprovalJourney;
};

type LeaveApproval = {
  id: string;
  requestId: string;
  stepName: string;
  stepOrder: number;
  leaveType: string;
  startDate: string;
  endDate: string;
  days: number;
  reason: string;
  requesterName: string;
  requesterCode: string;
  stationCode?: string;
  stationName?: string;
  profileType: "employee" | "contractor";
  requestedAt?: string | null;
  journey?: ApprovalJourney;
};

type WfhApproval = {
  attachment?: TimeOffAttachment | null;
  id: string;
  requestId: string;
  requestNo: string;
  stepName: string;
  stepOrder: number;
  startDate: string;
  endDate: string;
  days: number;
  reason: string;
  requesterName: string;
  requesterCode: string;
  stationCode?: string;
  stationName?: string;
  profileType: "employee" | "contractor";
  managerName?: string | null;
  managerNote?: string | null;
  queue?: "manager" | "hr";
  requestedAt?: string | null;
  managerDecidedAt?: string | null;
  journey?: ApprovalJourney;
};

type LocationSupportPackage = {
  id: string;
  punchDate: string;
  status: string;
  remarks: string | null;
  lat: number;
  lng: number;
  accuracyM: number | null;
  receivedAt: string | null;
  selfieUrl: string | null;
  workerName: string;
  workerCode: string | null;
  profileType: "employee" | "contractor";
  journey?: ApprovalJourney;
  previousReturn?: PreviousReturn | null;
};

type AttendanceApproval = {
  id: string;
  requestId: string;
  stepName: string;
  stepOrder: number;
  workerName: string;
  workerCode: string;
  stationCode?: string;
  stationName?: string;
  profileType: "employee" | "contractor";
  attendanceDate: string;
  currentInTime: string | null;
  currentOutTime: string | null;
  requestedInTime: string | null;
  requestedOutTime: string | null;
  reasonCode: string;
  remarks: string | null;
  evidenceUrl: string | null;
  createdAt: string;
  queue?: "manager" | "hr";
  journey?: ApprovalJourney;
  previousReturn?: PreviousReturn | null;
};

type RosterApproval = {
  id: string;
  planId: string;
  stepId: string | null;
  stageType: string;
  stageNumber: number;
  name: string;
  stationCode: string;
  stationName: string;
  rosterKind: string;
  effectiveFrom: string;
  periodEnd: string;
  revision: number;
  rowCount: number;
  submittedAt?: string | null;
  preview: {
    status: "ready" | "unavailable";
    baselineRevision: number | null;
    changedCells: number | null;
    affectedPeople: number | null;
    days: Array<{ weekday: number; date: string; working: number; weeklyOff: number }>;
    people: Array<{
      workerId: string;
      workerType: string;
      name: string;
      code: string;
      changes: Array<{
        weekday: number;
        date: string;
        before: { kind: "shift" | "weekly_off" | "not_rostered"; label: string; shiftCode: string | null };
        after: { kind: "shift" | "weekly_off" | "not_rostered"; label: string; shiftCode: string | null };
      }>;
    }>;
  };
  journey?: ApprovalJourney;
  previousReturn?: PreviousReturn | null;
};

type RosterSwapApproval = {
  id: string;
  rosterDate: string;
  requestedAt: string;
  requesterName: string;
  requesterCode: string;
  partnerName: string;
  partnerCode: string;
  requesterDayType: string;
  partnerDayType: string;
  requesterShift: { id: string; name: string; code: string; start_time: string; end_time: string } | null;
  partnerShift: { id: string; name: string; code: string; start_time: string; end_time: string } | null;
  requesterNote: string | null;
  partnerNote: string | null;
  journey?: ApprovalJourney;
};

type ReturnedRoster = {
  planId: string;
  name: string;
  stationCode: string;
  stationName: string;
  revisionNo: number;
  periodStart: string;
  periodEnd: string;
  returnedNote: string;
  updatedAt: string;
};

type ExitApproval = {
  id: string;
  caseId: string;
  caseNumber: string;
  stepName: string;
  stepOrder: number;
  requesterName: string;
  requesterCode: string;
  stationCode?: string;
  stationName?: string;
  profileType: "employee" | "contractor";
  requestedLastWorkingDate: string;
  reason: string;
  submittedAt: string | null;
  journey?: ApprovalJourney;
};

type ExitWithdrawalApproval = {
  id: string;
  caseId: string;
  caseNumber: string;
  requesterName: string;
  requesterCode: string;
  stationCode?: string;
  stationName?: string;
  profileType: "employee" | "contractor";
  requestedLastWorkingDate: string;
  reason: string;
  requestedAt: string | null;
  journey?: ApprovalJourney;
};

type ApprovalSection = ConnectApprovalSection;
type ReporteeScope = "immediate" | "team";

function first<T>(value: T | T[] | null | undefined) { return Array.isArray(value) ? value[0] : value; }
function money(value: number | null | undefined) { return `₹${Number(value ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`; }
function displayDate(value: string) { return value.split("-").reverse().join("/"); }
function dateTime(value: string | null) {
  return value ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(value)) : "—";
}
function statusLabel(status: string) {
  return status.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}
function expenseDocumentLabel(attachment: Attachment) {
  if (attachment.document_kind === "supporting_approval") return "Special approval proof";
  if (!attachment.item_id) return attachment.file_name === "receipts.pdf" ? "Receipt pack · whole claim" : "Trip receipt";
  const proof = proofKind(attachment.file_name);
  return proof === "opening" ? "Opening photo" : proof === "closing" ? "Closing photo" : "Bill";
}
function expenseCategoryName(item: ExpenseItem) {
  return first(item.hr_expense_categories)?.name ?? "Expense";
}
function expenseLineDetail(item: ExpenseItem) {
  if (item.finance_policy_snapshot?.mileage) return item.description || "Business travel";
  const parts = [item.merchant, item.description].map((value) => String(value ?? "").trim()).filter(Boolean);
  if (parts.length === 2 && parts[0].toLowerCase() === parts[1].toLowerCase()) parts.pop();
  if (Number(item.quantity) > 1) parts.push(`Qty ${item.quantity}`);
  return parts.join(" · ") || "—";
}
/** What will be paid for a line: Finance's figure when set, otherwise the policy-eligible amount. */
function expensePayable(item: ExpenseItem) {
  return Number(item.approved_amount ?? item.finance_policy_snapshot?.eligible_amount ?? item.amount);
}
function ExpenseClaimSummary({
  purpose,
  tripFrom,
  tripTo,
  totalClaimed,
  totalApproved,
  visitStations,
  requestNote,
  requesterCode
}: {
  purpose: string;
  tripFrom?: string | null;
  tripTo?: string | null;
  totalClaimed: number;
  totalApproved?: number | null;
  visitStations?: string[];
  requestNote?: string | null;
  requesterCode?: string | null;
}) {
  return (
    <dl className="dx-approval-facts">
      <div><dt>Purpose</dt><dd>{purpose || "—"}</dd></div>
      {requesterCode ? <div><dt>Employee code</dt><dd>{requesterCode}</dd></div> : null}
      {(tripFrom || tripTo) ? (
        <div><dt>Period</dt><dd>{tripFrom ? displayDate(tripFrom) : "—"} – {tripTo ? displayDate(tripTo) : "—"}</dd></div>
      ) : null}
      <div><dt>Claimed</dt><dd>{money(totalClaimed)}{totalApproved != null ? ` · approved ${money(totalApproved)}` : ""}</dd></div>
      {visitStations?.length ? <div><dt>Visit stations</dt><dd>{visitStations.join(", ")}</dd></div> : null}
      {requestNote ? <div><dt>Request note</dt><dd>{requestNote}</dd></div> : null}
    </dl>
  );
}
function ExpenseFiles({ files, title }: { files: Attachment[]; title: string }) {
  if (!files.length) return null;
  return <div className="dx-proof-list">{files.map((file,index) => {
    const label = expenseDocumentLabel(file) + (files.length > 1 && proofKind(file.file_name) === "bill" ? " " + (index+1) : "");
    return file.url ? <ConnectAttachmentViewer key={file.id}
      files={[{label,url:file.url,fileName:file.file_name,mimeType:file.content_type || (file.file_name.toLowerCase().endsWith(".pdf") ? "application/pdf" : undefined)}]}
      title={title + " · " + label} trigger={<><FileText/>{label}</>}/>
      : <small key={file.id}>{label} unavailable. Refresh to retry.</small>;
  })}</div>;
}

function ExpenseClaimLines({ items, attachments = [] }: { items: ExpenseItem[]; attachments?: Attachment[] }) {
  const general = attachments.filter(a => !a.item_id || !items.some(i=>i.id===a.item_id));
  const totals = new Map<string,number>();
  for (const line of items) {
    const category = expenseCategoryName(line);
    totals.set(category,(totals.get(category)||0)+Math.round(Number(line.amount)*100));
  }
  const days = byExpenseDay(items);
  return <section className="dx-day-report" aria-label="Expense claim lines">
    <div className="dx-day-totals">
      <strong>{days.length} expense {days.length === 1 ? "day" : "days"}</strong>
      {Array.from(totals,([name,paise]) => <span key={name}>{name} <b>{money(paise/100)}</b></span>)}
    </div>
    {days.map(day => <section key={day.date} className="dx-claim-day">
      <header><strong>{displayDate(day.date)}</strong><span>Day total <b>{money(day.paise/100)}</b></span></header>
      {day.lines.map(item => {
        const quote = item.finance_policy_snapshot;
        const files = attachments.filter(file=>file.item_id === item.id);
        const name = expenseCategoryName(item);
        const amount = expensePayable(item);
        return <div className="dx-claim-entry" key={item.id}>
          <div>
            <b>{name}</b> · {expenseLineDetail(item)}
            {quote?.mileage && <strong className="dx-mileage-detail">{mileageLabel(quote.mileage)}</strong>}
            {quote && (quote.limit_amount != null || quote.finance_adjustment || quote.expense_allowed === false) && <small>{expensePolicyMessage(quote)}</small>}
            {item.reviewer_note && <small>{item.reviewer_note}</small>}
            <ExpenseFiles files={files} title={displayDate(day.date) + " · " + name}/>
            {!files.length && !quote?.mileage && <small>{general.some(a=>a.document_kind !== "supporting_approval") ? "No linked bill. Check the trip documents below." : "No bill attached."}</small>}
          </div>
          <div><b>{money(item.amount)}</b>{amount !== Number(item.amount) && <small>Payable {money(amount)}</small>}</div>
        </div>;
      })}
    </section>)}
    {items.some(i=>i.finance_policy_snapshot && i.finance_policy_snapshot.limit_amount == null) && <small>Some entries have no designation limit. The usual approval policy applies.</small>}
    {general.length > 0 && <div><b>Trip documents</b><ExpenseFiles files={general} title="Trip documents"/></div>}
  </section>;
}
function expensePolicyState(quote?: ExpensePolicyQuote | null) {
  if (quote?.finance_adjustment) return { label: "Adjusted by Finance", tone: "warning" };
  if (!quote || quote.limit_amount == null) return { label: "Policy not configured", tone: "neutral" };
  if (quote.expense_allowed === false) return { label: "Not allowed", tone: "danger" };
  if (quote.excess_amount <= 0) return { label: "Within policy", tone: "success" };
  if (quote.excess_action === "cap") return { label: "Capped to policy", tone: "warning" };
  return { label: "Exception approval", tone: "danger" };
}
function profileLabel(profileType: "employee" | "contractor") {
  return profileType === "contractor" ? "Contractor" : "Employee";
}
function displayTime(value: string | null) {
  if (!value) return "—";
  const match = value.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return value;
  return `${String(Number(match[1])).padStart(2, "0")}:${match[2]}`;
}
function regularizationReasonLabel(reasonCode: string) {
  switch (reasonCode) {
    case "missed_in": return "Missed IN punch";
    case "missed_out": return "Missed OUT punch";
    case "missed_both": return "Missed both punches";
    case "incorrect_in": return "Incorrect IN time";
    case "incorrect_out": return "Incorrect OUT time";
    case "late_in_permission": return "Permission – late IN";
    case "early_out_permission": return "Permission – early OUT";
    default: return "Other correction";
  }
}
function rosterStageLabel(stageType: string) {
  switch (stageType) {
    case "level_1": return "Level 1 approval";
    case "level_2": return "Level 2 approval";
    case "hr": return "Workforce approval";
    default: return "Roster approval";
  }
}
function rosterSwapShiftLabel(shift: RosterSwapApproval["requesterShift"], dayType: string) {
  if (dayType === "weekly_off") return "Weekly off";
  if (!shift) return "Shift not assigned";
  const start = String(shift.start_time ?? "").match(/^(\d{1,2}):(\d{2})/);
  const end = String(shift.end_time ?? "").match(/^(\d{1,2}):(\d{2})/);
  if (!start || !end) return "Shift not assigned";
  return `${String(Number(start[1])).padStart(2, "0")}:${start[2]}–${String(Number(end[1])).padStart(2, "0")}:${end[2]}`;
}
function personWithLocation(name: string, stationName?: string | null, stationCode?: string | null) {
  const place = String(stationCode || stationName || "").trim();
  return place ? `${name} · ${place}` : name;
}

function ApprovalHead({
  eyebrow,
  name,
  meta,
  badge
}: {
  eyebrow: string;
  name: string;
  meta: string;
  badge: ReactNode;
}) {
  return (
    <div className="dx-approval-card-head">
      <div>
        <p className="dx-approval-eyebrow">{eyebrow}</p>
        <h2>{name}</h2>
        <p className="dx-approval-sub">{meta}</p>
      </div>
      {badge}
    </div>
  );
}

function ApprovalNote({
  id,
  notes,
  onChange,
  placeholder
}: {
  id: string;
  notes: Record<string, string>;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <label className="dx-approval-note-field">
      <span>Review note</span>
      <textarea
        aria-label="Review note"
        className="dx-approval-note-input"
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        rows={2}
        value={notes[id] ?? ""}
      />
    </label>
  );
}

function ApprovalToolbar({
  saving,
  onReturn,
  onReject,
  onApprove,
  showReturn = true,
  approveLabel = "Approve",
  rejectLabel = "Reject",
  approveDisabled = false
}: {
  saving: boolean;
  onReturn?: () => void;
  onReject: () => void;
  onApprove: () => void;
  showReturn?: boolean;
  approveLabel?: string;
  rejectLabel?: string;
  approveDisabled?: boolean;
}) {
  return (
    <div className={`dx-approval-toolbar${showReturn ? "" : " duo"}`}>
      {showReturn && onReturn ? (
        <button className="toolbar-return" disabled={saving} onClick={onReturn} type="button">
          <RotateCcw />Return
        </button>
      ) : null}
      <button className="toolbar-reject" disabled={saving} onClick={onReject} type="button">
        <X />{rejectLabel}
      </button>
      <button className="toolbar-approve" disabled={saving || approveDisabled} onClick={onApprove} type="button">
        <Check />{approveLabel}
      </button>
    </div>
  );
}

function ApprovalRow({
  eyebrow,
  name,
  meta,
  badge,
  onReview,
  onApprove,
  approveLabel = "Approve",
  saving,
  readOnly = false
}: {
  eyebrow: string;
  name: string;
  meta: string;
  badge: ReactNode;
  onReview?: () => void;
  onApprove?: () => void;
  approveLabel?: string;
  saving: boolean;
  readOnly?: boolean;
}) {
  const info = (
    <>
      <span aria-hidden="true" className="dx-approval-avatar">{name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("") || "?"}</span>
      <div className="dx-approval-row-main">
        <div className="dx-approval-row-top">
          <p className="dx-approval-row-eyebrow">{eyebrow}</p>
        </div>
        <strong>{name}</strong>
        <p className="dx-approval-row-meta">{meta}</p>
      </div>
    </>
  );
  return (
    <div className="dx-approval-row">
      {readOnly || !onReview ? <div className="dx-approval-row-info">{info}</div> : (
        <button className="dx-approval-row-info" onClick={onReview} type="button">{info}</button>
      )}
      <div className="dx-approval-row-footer">
        <span className="dx-approval-row-badge">{badge}</span>
        <div className="dx-approval-row-actions">
          {readOnly || !onReview ? null : (
            <button aria-label="Review details" className="dx-approval-row-view" onClick={onReview} title="Review details" type="button">
              <span>Review</span><ChevronRight />
            </button>
          )}
          {onApprove ? (
            <button aria-label={approveLabel} className="dx-approval-row-approve" disabled={saving} onClick={onApprove} title={approveLabel} type="button">
              <Check /><span>{approveLabel}</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ApprovalModal({ title, onClose, children, wide = false, compactAdvance = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; compactAdvance?: boolean }) {
  return <ConnectDialog className={`dx-approval-modal${wide ? " dx-approval-modal-wide" : ""}${compactAdvance ? " dx-advance-modal" : ""}`} eyebrow={`Approval inbox · ${title}`} onClose={onClose} title="Review request">
    <div className="dx-approval-modal-body">{children}</div>
  </ConnectDialog>;
}

function journeyStatus(status: string, isCurrent: boolean) {
  if (status === "pending") return isCurrent ? "Current" : "Upcoming";
  if (["waiting", "queued"].includes(status)) return "Upcoming";
  return statusLabel(status);
}

function ApprovalJourneyCell({
  journey,
  submittedAt,
  submittedBy,
  currentStep
}: {
  journey?: ApprovalJourney;
  submittedAt?: string | null;
  submittedBy: string;
  currentStep: string;
}) {
  const value = journey ?? { submittedAt: submittedAt ?? null, submittedBy, currentStep, approvedCount: 0, totalSteps: 1, steps: [] };
  return (
    <details className="dx-approval-journey">
      <summary>
        <span><Clock3 /><span><small>Journey · {dateTime(value.submittedAt)}</small><strong>{value.currentStep}</strong></span></span>
        <span><b>{value.approvedCount ? `${value.approvedCount} approved` : "New request"}</b><ChevronDown /></span>
      </summary>
      <div className="dx-approval-journey-body">
        <div className="dx-approval-journey-step submitted">
          <i><Check /></i>
          <span><strong>Submitted</strong><small>{value.submittedBy}</small></span>
          <time>{dateTime(value.submittedAt)}</time>
        </div>
        {(() => {
          const firstPendingIndex = value.steps.findIndex((step) => step.status === "pending");
          return value.steps.map((step, index) => {
            const isCurrent = step.status === "pending" && index === firstPendingIndex;
            return (
              <div className={`dx-approval-journey-step status-${step.status}${isCurrent ? " is-current" : ""}`} key={step.id}>
                <i>{step.status === "approved" ? <Check /> : step.status === "rejected" ? <X /> : step.status === "returned" ? <RotateCcw /> : <Clock3 />}</i>
                <span>
                  <strong>{statusLabel(step.label)}</strong>
                  <small>{step.actorName || (step.label === "hr" ? "Any workforce approver" : step.status === "pending" ? "Awaiting assigned approver" : "No approver assigned")}{step.note ? ` · ${step.note}` : ""}</small>
                </span>
                <time><b>{journeyStatus(step.status, isCurrent)}</b>{step.actedAt ? dateTime(step.actedAt) : ""}</time>
              </div>
            );
          });
        })()}
      </div>
    </details>
  );
}

function PreviousReturnCell({ previousReturn }: { previousReturn?: PreviousReturn | null }) {
  if (!previousReturn?.note) return null;
  return (
    <details className="dx-approval-journey dx-approval-previous-return">
      <summary>
        <span><RotateCcw /><span><small>Previous return</small><strong>{previousReturn.returnedAt ? dateTime(previousReturn.returnedAt) : "Date not recorded"}</strong></span></span>
        <span><b>Last return note</b><ChevronDown /></span>
      </summary>
      <div className="dx-approval-journey-body">
        <div className="dx-approval-journey-step status-returned">
          <i><RotateCcw /></i>
          <span>
            <strong>Returned for changes</strong>
            <small>{previousReturn.returnedBy ? `${previousReturn.returnedBy} · ${previousReturn.note}` : previousReturn.note}</small>
          </span>
          <time>{previousReturn.returnedAt ? dateTime(previousReturn.returnedAt) : "Date not recorded"}</time>
        </div>
      </div>
    </details>
  );
}

const rosterDayLabels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function RosterAssignment({ value, side }: {
  value: RosterApproval["preview"]["people"][number]["changes"][number]["before"];
  side: "before" | "after";
}) {
  return (
    <span className={`dx-roster-assignment ${value.kind} ${side}`}>
      <strong>{value.label}</strong>
      {value.shiftCode ? <small>{value.shiftCode}</small> : null}
    </span>
  );
}

type RosterFullPreviewCell = { date: string; dayType: "working" | "weekly_off" | "blank"; shiftCode: string | null; shiftLabel: string | null };
type RosterFullPreview = { planId: string; dates: string[]; people: Array<{ workerType: string; workerId: string; name: string; code: string; days: RosterFullPreviewCell[] }> };

function dayLabel(date: string) {
  return new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}
function dateLabel(date: string) {
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

function RosterApprovalPreview({ approval, account }: { approval: RosterApproval; account: AppAccount }) {
  const preview = approval.preview;
  const [tab, setTab] = useState<"changes" | "full">("changes");
  const [fullPreview, setFullPreview] = useState<RosterFullPreview | null>(null);
  const [fullLoading, setFullLoading] = useState(false);
  const [fullError, setFullError] = useState<string | null>(null);

  function loadFull() {
    if (fullPreview || fullLoading) return;
    setFullLoading(true);
    setFullError(null);
    const params = new URLSearchParams({ planId: approval.planId, accountId: account.id, profileType: account.profileType });
    fetch(`/api/connect/approvals/roster-preview?${params}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((data: RosterFullPreview & { error?: string }) => {
        setFullLoading(false);
        if (data.error) { setFullError(data.error); return; }
        setFullPreview(data);
      })
      .catch(() => { setFullLoading(false); setFullError("Could not load the full roster."); });
  }

  if (!preview || preview.status !== "ready") {
    return (
      <div className="dx-roster-preview-unavailable" role="alert">
        <strong>Roster comparison unavailable</strong>
        <span>Reload this approval before approving. You can still return or reject it with a note.</span>
      </div>
    );
  }
  return (
    <section className="dx-roster-preview" aria-label="Updated roster comparison">
      <header>
        <div>
          <small>Updated roster</small>
          <strong>{preview.changedCells} changed day{preview.changedCells === 1 ? "" : "s"} · {preview.affectedPeople} {preview.affectedPeople === 1 ? "person" : "people"}</strong>
        </div>
        <span>{preview.baselineRevision ? `Compared with Rev ${preview.baselineRevision}` : "New roster"}</span>
      </header>
      <div className="dx-roster-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "changes"} className={tab === "changes" ? "active" : ""} onClick={() => setTab("changes")}>Changes</button>
        <button role="tab" aria-selected={tab === "full"} className={tab === "full" ? "active" : ""} onClick={() => { setTab("full"); loadFull(); }}>Full roster</button>
      </div>
      {tab === "changes" ? (
        <>
          <div className="dx-roster-coverage" aria-label="Proposed daily staffing">
            {preview.days.map((day) => (
              <div key={day.weekday}>
                <strong>{rosterDayLabels[day.weekday - 1]}</strong>
                <span>{day.working} working</span>
                <small>{day.weeklyOff} off</small>
              </div>
            ))}
          </div>
          {preview.people.length ? (
            <div className="dx-roster-change-list">
              {preview.people.map((person) => (
                <article key={`${person.workerType}:${person.workerId}`}>
                  <header>
                    <div><strong>{person.name}</strong><small>{person.code}</small></div>
                    <span>{person.changes.length} change{person.changes.length === 1 ? "" : "s"}</span>
                  </header>
                  <div className="dx-roster-person-changes">
                    {person.changes.map((change) => (
                      <div key={change.weekday}>
                        <time dateTime={change.date}><strong>{rosterDayLabels[change.weekday - 1]}</strong><small>{displayDate(change.date).slice(0, 5)}</small></time>
                        <RosterAssignment side="before" value={change.before} />
                        <span className="dx-roster-change-arrow" aria-label="changed to">→</span>
                        <RosterAssignment side="after" value={change.after} />
                      </div>
                    ))}
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="dx-roster-no-changes"><Check /><span><strong>No assignment differences</strong><small>The submitted pattern matches the previous approved revision.</small></span></div>
          )}
        </>
      ) : (
        <div className="dx-roster-full-grid-wrap">
          {fullLoading ? <p className="dx-roster-full-status">Loading full roster…</p> : null}
          {fullError ? <p className="dx-roster-full-status" role="alert">{fullError}</p> : null}
          {fullPreview ? (
            <table className="dx-roster-full-grid">
              <thead>
                <tr>
                  <th>Person</th>
                  {fullPreview.dates.map((d) => (
                    <th key={d}><span>{dayLabel(d)}</span><strong>{dateLabel(d)}</strong></th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {fullPreview.people.length ? fullPreview.people.map((person) => (
                  <tr key={`${person.workerType}:${person.workerId}`}>
                    <th><strong>{person.name}</strong><small>{person.code}</small></th>
                    {person.days.map((cell) => (
                      <td key={cell.date} className={cell.dayType === "weekly_off" ? "dx-roster-cell-off" : cell.dayType === "working" ? "dx-roster-cell-working" : "dx-roster-cell-blank"}>
                        {cell.dayType === "weekly_off" ? <><strong>Week Off</strong><small>Rest day</small></> : null}
                        {cell.dayType === "working" ? <><strong>{cell.shiftCode ?? "Shift"}</strong><small>{cell.shiftLabel}</small></> : null}
                        {cell.dayType === "blank" ? <small>—</small> : null}
                      </td>
                    ))}
                  </tr>
                )) : (
                  <tr><td colSpan={fullPreview.dates.length + 1}>No assignments on this roster.</td></tr>
                )}
              </tbody>
            </table>
          ) : null}
        </div>
      )}
    </section>
  );
}

export function ConnectApprovalInbox({ account, active = true, initialSection }: { account: AppAccount; active?: boolean; initialSection?: ApprovalSection | null }) {
  const { markLoaded, setReload } = useKeepAliveRefresh(active);
  const [section, setSection] = useState<ApprovalSection>(initialSection ?? "time-off");
  useEffect(() => { if (initialSection) setSection(initialSection); }, [initialSection]);
  const [reporteeScope, setReporteeScope] = useState<ReporteeScope>("immediate");
  const [reimbursements, setReimbursements] = useState<ReimbursementApproval[]>([]);
  const [preRequestApprovals, setPreRequestApprovals] = useState<PreRequestApproval[]>([]);
  const [payAdvanceApprovals, setPayAdvanceApprovals] = useState<PayAdvanceApproval[]>([]);
  const [payAdvanceOversight, setPayAdvanceOversight] = useState<PayAdvanceApproval[]>([]);
  const [paymentApprovals, setPaymentApprovals] = useState<PaymentApproval[]>([]);
  const [payAdvanceError, setPayAdvanceError] = useState("");
  const [payAdvanceTerms, setPayAdvanceTerms] = useState<Record<string, { amount: string; installments: string }>>({});
  const [expenseOversight, setExpenseOversight] = useState<ReimbursementOversightSummary[]>([]);
  const [preRequestOversight, setPreRequestOversight] = useState<PreRequestOversightSummary[]>([]);
  const [expenseOversightDetail, setExpenseOversightDetail] = useState<ReimbursementOversightDetail | null>(null);
  const [expenseOversightLoadingId, setExpenseOversightLoadingId] = useState<string | null>(null);
  const [leaveApprovals, setLeaveApprovals] = useState<LeaveApproval[]>([]);
  const [wfhApprovals, setWfhApprovals] = useState<WfhApproval[]>([]);
  const [wfhHrApprovals, setWfhHrApprovals] = useState<WfhApproval[]>([]);
  const [businessTripApprovals, setBusinessTripApprovals] = useState<WfhApproval[]>([]);
  const [businessTripHrApprovals, setBusinessTripHrApprovals] = useState<WfhApproval[]>([]);
  const [attendanceApprovals, setAttendanceApprovals] = useState<AttendanceApproval[]>([]);
  const [attendanceHrApprovals, setAttendanceHrApprovals] = useState<AttendanceApproval[]>([]);
  const [rosterApprovals, setRosterApprovals] = useState<RosterApproval[]>([]);
  const [rosterSwapApprovals, setRosterSwapApprovals] = useState<RosterSwapApproval[]>([]);
  const [returnedRosters, setReturnedRosters] = useState<ReturnedRoster[]>([]);
  const [editingReturnedRosterId, setEditingReturnedRosterId] = useState<string | null>(null);
  const [exitApprovals, setExitApprovals] = useState<ExitApproval[]>([]);
  const [exitWithdrawalApprovals, setExitWithdrawalApprovals] = useState<ExitWithdrawalApproval[]>([]);
  const [supportPackages, setSupportPackages] = useState<LocationSupportPackage[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [payableEdit, setPayableEdit] = useState<{ itemId: string; amount: string; note: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [othersOpen, setOthersOpen] = useState(false);
  const othersRef = useRef<HTMLDivElement | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  function closeModal() { setActiveKey(null); setExpenseOversightDetail(null); setPayableEdit(null); }
  async function act(fn: () => Promise<void>) { await fn(); closeModal(); }

  useEffect(() => {
    if (!othersOpen) return;
    function onPointerDown(event: MouseEvent | TouchEvent) {
      const target = event.target as Node | null;
      if (othersRef.current && target && !othersRef.current.contains(target)) {
        setOthersOpen(false);
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOthersOpen(false);
      othersRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
    };
  }, [othersOpen]);

  const load = useCallback(async (background = false) => {
    if (!background) setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ accountId: account.id, profileType: account.profileType, reporteeScope });
      const [reimbursementResponse, leaveResponse] = await Promise.all([
        fetch(`/api/connect/reimbursements?${query}`, { cache: "no-store" }),
        fetch(`/api/connect/approvals?${query}`, { cache: "no-store" })
      ]);
      const reimbursementPayload = await reimbursementResponse.json();
      const leavePayload = await leaveResponse.json();
      if (!reimbursementResponse.ok) throw new Error(reimbursementPayload.error || "Unable to load approvals.");
      if (!leaveResponse.ok) throw new Error(leavePayload.error || "Unable to load time-off approvals.");
      const nextClaims = reimbursementPayload.approvals ?? [];
      const nextPreRequests = reimbursementPayload.preRequestApprovals ?? [];
      setReimbursements(nextClaims);
      setPreRequestApprovals(nextPreRequests);
      const actionableClaimIds = new Set(nextClaims.map((entry: ReimbursementApproval) => entry.claim.id));
      setExpenseOversight((reimbursementPayload.expenseOversight ?? []).filter((entry: ReimbursementOversightSummary) => !actionableClaimIds.has(entry.id)));
      const actionablePreRequestIds = new Set(nextPreRequests.map((entry: PreRequestApproval) => entry.request.id));
      setPreRequestOversight((reimbursementPayload.preRequestOversight ?? []).filter((entry: PreRequestOversightSummary) => !actionablePreRequestIds.has(entry.id)));
      setLeaveApprovals(leavePayload.leaveApprovals ?? []);
      setWfhApprovals(leavePayload.wfhApprovals ?? []);
      setWfhHrApprovals(leavePayload.wfhHrApprovals ?? []);
      setBusinessTripApprovals(leavePayload.businessTripApprovals ?? []);
      setBusinessTripHrApprovals(leavePayload.businessTripHrApprovals ?? []);
      setAttendanceApprovals(leavePayload.attendanceApprovals ?? []);
      setAttendanceHrApprovals(leavePayload.attendanceHrApprovals ?? []);
      setRosterApprovals(leavePayload.rosterApprovals ?? []);
      setRosterSwapApprovals(leavePayload.rosterSwapApprovals ?? []);
      setReturnedRosters(leavePayload.returnedRosters ?? []);
      setExitApprovals(leavePayload.exitApprovals ?? []);
      setExitWithdrawalApprovals(leavePayload.exitWithdrawalApprovals ?? []);
      setPayAdvanceApprovals(leavePayload.payAdvanceApprovals ?? []);
      setPayAdvanceOversight(leavePayload.payAdvanceOversight ?? []);
      setPaymentApprovals(leavePayload.paymentApprovals ?? []);
      setSupportPackages(leavePayload.locationSupportPackages ?? []);
      setSection((current) => {
        if (!initialSection && current === "time-off" && !(leavePayload.leaveApprovals ?? []).length) {
          if (nextClaims.length || nextPreRequests.length) return "reimbursements";
          if ((leavePayload.attendanceApprovals ?? []).length || (leavePayload.attendanceHrApprovals ?? []).length) return "attendance";
          if ((leavePayload.rosterSwapApprovals ?? []).length || (leavePayload.rosterApprovals ?? []).length) return "rosters";
          if ((leavePayload.exitApprovals ?? []).length || (leavePayload.exitWithdrawalApprovals ?? []).length) return "exits";
          if ((leavePayload.locationSupportPackages ?? []).length) return "location-integrity";
          if ((leavePayload.wfhApprovals ?? []).length || (leavePayload.wfhHrApprovals ?? []).length) return "wfh";
          if ((leavePayload.businessTripApprovals ?? []).length || (leavePayload.businessTripHrApprovals ?? []).length) return "business-trip";
          if ((leavePayload.payAdvanceApprovals ?? []).length) return "pay-advances";
        }
        return current;
      });
    } catch (reason) { setError(userFacingError(reason, "Unable to load approvals.")); }
    finally { if (!background) setLoading(false); markLoaded(); }
  }, [account.id, account.profileType, reporteeScope, markLoaded, initialSection]);
  setReload(() => load(true));

  useEffect(() => { void load(); }, [load]);

  function setNote(id: string, value: string) {
    setNotes((current) => ({ ...current, [id]: value }));
  }

  async function decidePayAdvance(approval: PayAdvanceApproval, decision: "approved" | "rejected" | "returned") {
    setSaving(true); setPayAdvanceError("");
    try {
      const response = await fetch("/api/connect/approvals", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: account.id, profileType: account.profileType,
          payAdvanceRequestId: approval.requestId, decision, note: notes[approval.id] ?? "",
          ...(decision === "approved" ? {
            approvedAmount: payAdvanceTerms[approval.id]?.amount ?? approval.approvedAmount ?? approval.requestedAmount,
            approvedInstallments: payAdvanceTerms[approval.id]?.installments ?? approval.installments
          } : {}) })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to record the pay advance decision.");
      setNotice(payload.notice); closeModal(); await load();
    } catch (reason) { setPayAdvanceError(userFacingError(reason, "Unable to record the pay advance decision.")); }
    finally { setSaving(false); }
  }

  async function decidePayment(paymentRequestId: string, decision: "approved" | "returned" | "rejected") {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/approvals", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: account.id, profileType: account.profileType,
          paymentRequestId, decision, comments: notes[paymentRequestId] ?? "" })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to record the payment decision.");
      setNotice(payload.notice); closeModal(); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to record the payment decision.")); }
    finally { setSaving(false); }
  }

  async function openExpenseOversight(claimId: string) {
    setExpenseOversightLoadingId(claimId);
    setExpenseOversightDetail(null);
    setError("");
    try {
      const query = new URLSearchParams({
        kind: "oversight_claim",
        claimId,
        accountId: account.id,
        profileType: account.profileType
      });
      const response = await fetch(`/api/connect/reimbursements?${query}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to load reimbursement details.");
      setExpenseOversightDetail(payload.claim);
      setActiveKey(`reimbursement-oversight:${claimId}`);
    } catch (reason) {
      setError(userFacingError(reason, "Unable to load reimbursement details."));
    } finally {
      setExpenseOversightLoadingId(null);
    }
  }

  async function decideReimbursement(claimId: string, action: "approved" | "returned" | "rejected") {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/reimbursements", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: account.id, profileType: account.profileType, kind: "claim", claimId, action, note: notes[claimId] ?? "" })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to update reimbursement.");
      setNotice(payload.notice); setNotes((current) => ({ ...current, [claimId]: "" })); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to update reimbursement.")); }
    finally { setSaving(false); }
  }

  /** Finance sets the payable amount of one line; the claim stays open for the decision. */
  async function adjustReimbursementItem(claimId: string, item: ExpenseItem) {
    if (!payableEdit || payableEdit.itemId !== item.id) return;
    const amount = Number(payableEdit.amount);
    if (payableEdit.amount.trim() === "" || !Number.isFinite(amount) || amount < 0) { setError("Enter a valid payable amount."); return; }
    if (amount > Number(item.amount)) { setError(`The payable amount cannot exceed the claimed bill amount of ${money(item.amount)}.`); return; }
    if (payableEdit.note.trim().length < 3) { setError("Record why the payable amount is being changed."); return; }
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/reimbursements", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: account.id, profileType: account.profileType, kind: "claim", action: "adjust_item", claimId, itemId: item.id, amount, note: payableEdit.note.trim() })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to update the payable amount.");
      setNotice(payload.notice); setPayableEdit(null); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to update the payable amount.")); }
    finally { setSaving(false); }
  }

  async function decidePreRequest(requestId: string, action: "approved" | "rejected") {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/reimbursements", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: account.id,
          profileType: account.profileType,
          kind: "pre_request",
          requestId,
          action,
          note: notes[`pre:${requestId}`] ?? ""
        })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to update reimbursement request.");
      setNotice(payload.notice); setNotes((current) => ({ ...current, [`pre:${requestId}`]: "" })); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to update reimbursement request.")); }
    finally { setSaving(false); }
  }

  async function decideLeave(requestId: string, decision: "approved" | "rejected") {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: account.id, profileType: account.profileType, requestId, decision, note: notes[requestId] ?? "" })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to update time-off approval.");
      setNotice(payload.notice); setNotes((current) => ({ ...current, [requestId]: "" })); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to update time-off approval.")); }
    finally { setSaving(false); }
  }

  async function decideWfh(requestId: string, decision: "approved" | "rejected" | "returned", queue: "manager" | "hr" = "manager") {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: account.id,
          profileType: account.profileType,
          wfhRequestId: requestId,
          wfhQueue: queue,
          decision,
          note: notes[`wfh:${requestId}`] ?? "",
          ...(queue === "hr" ? { defaultIn: "09:00", defaultOut: "18:00" } : {})
        })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to update WFH approval.");
      setNotice(payload.notice); setNotes((current) => ({ ...current, [`wfh:${requestId}`]: "" })); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to update WFH approval.")); }
    finally { setSaving(false); }
  }

  async function decideBusinessTrip(requestId: string, decision: "approved" | "rejected" | "returned", queue: "manager" | "hr" = "manager") {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: account.id,
          profileType: account.profileType,
          businessTripRequestId: requestId,
          businessTripQueue: queue,
          decision,
          note: notes[`business-trip:${requestId}`] ?? "",
          ...(queue === "hr" ? { defaultIn: "09:00", defaultOut: "18:00" } : {})
        })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to update business trip approval.");
      setNotice(payload.notice); setNotes((current) => ({ ...current, [`business-trip:${requestId}`]: "" })); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to update business trip approval.")); }
    finally { setSaving(false); }
  }

  async function decideAttendance(requestId: string, decision: "approved" | "rejected" | "returned", queue: "manager" | "hr" = "manager") {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: account.id,
          profileType: account.profileType,
          attendanceRequestId: requestId,
          attendanceQueue: queue,
          decision,
          note: notes[requestId] ?? ""
        })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to update attendance approval.");
      setNotice(payload.notice); setNotes((current) => ({ ...current, [requestId]: "" })); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to update attendance approval.")); }
    finally { setSaving(false); }
  }

  async function decideSupportPackage(reviewId: string, decision: "approved" | "returned" | "rejected") {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: account.id, profileType: account.profileType, reporteeScope, reviewId, decision, note: notes[reviewId] ?? "" })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to update support package.");
      setNotice(payload.notice); setNotes((current) => ({ ...current, [reviewId]: "" })); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to update support package.")); }
    finally { setSaving(false); }
  }

  async function decideRoster(approval: RosterApproval, decision: "approved" | "returned" | "rejected") {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: account.id,
          profileType: account.profileType,
          rosterPlanId: approval.planId,
          rosterStepId: approval.stepId,
          decision,
          note: notes[approval.id] ?? ""
        })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to update roster approval.");
      setNotice(payload.notice); setNotes((current) => ({ ...current, [approval.id]: "" })); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to update roster approval.")); }
    finally { setSaving(false); }
  }

  async function resubmitReturnedRoster(planId: string) {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: account.id, profileType: account.profileType, resubmitRosterPlanId: planId, note: notes[planId] ?? "" })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to resubmit roster.");
      setNotice(payload.notice); setNotes((current) => ({ ...current, [planId]: "" })); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to resubmit roster.")); }
    finally { setSaving(false); }
  }

  async function decideRosterSwap(requestId: string, decision: "approved" | "rejected") {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: account.id,
          profileType: account.profileType,
          rosterSwapRequestId: requestId,
          decision,
          note: notes[requestId] ?? ""
        })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to update shift swap.");
      setNotice(payload.notice); setNotes((current) => ({ ...current, [requestId]: "" })); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to update shift swap.")); }
    finally { setSaving(false); }
  }

  async function decideExit(approvalId: string, decision: "approved" | "rejected") {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: account.id,
          profileType: account.profileType,
          exitApprovalId: approvalId,
          decision,
          note: notes[`exit:${approvalId}`] ?? ""
        })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to update exit approval.");
      setNotice(payload.notice); setNotes((current) => ({ ...current, [`exit:${approvalId}`]: "" })); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to update exit approval.")); }
    finally { setSaving(false); }
  }

  async function decideExitWithdrawal(caseId: string, decision: "approved" | "rejected") {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/approvals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: account.id,
          profileType: account.profileType,
          exitWithdrawalCaseId: caseId,
          decision,
          note: notes[`exit-withdraw:${caseId}`] ?? ""
        })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to update exit withdrawal.");
      setNotice(payload.notice); setNotes((current) => ({ ...current, [`exit-withdraw:${caseId}`]: "" })); await load();
    } catch (reason) { setError(userFacingError(reason, "Unable to update exit withdrawal.")); }
    finally { setSaving(false); }
  }

  const attendanceCount = attendanceApprovals.length + attendanceHrApprovals.length;
  const rosterCount = rosterApprovals.length + rosterSwapApprovals.length + returnedRosters.length;
  const reimbursementCount = reimbursements.length + preRequestApprovals.length;
  const exitCount = exitApprovals.length + exitWithdrawalApprovals.length;
  const businessTripCount = businessTripApprovals.length + businessTripHrApprovals.length;
  const wfhCount = wfhApprovals.length + wfhHrApprovals.length;
  const scopeName = reporteeScope === "immediate" ? "immediate reportees" : "entire reporting team";
  const othersCount = leaveApprovals.length + reimbursementCount + wfhCount + businessTripCount + exitCount + payAdvanceApprovals.length + paymentApprovals.length;
  const pendingCount = attendanceCount + rosterCount + supportPackages.length + othersCount;
  const othersActive = section === "time-off" || section === "reimbursements" || section === "wfh" || section === "business-trip" || section === "exits" || section === "pay-advances" || section === "payments";
  const othersLabel = section === "time-off"
    ? "Time off"
    : section === "reimbursements"
      ? "Expenses"
      : section === "wfh"
        ? "WFH"
        : section === "business-trip"
          ? "Business trip"
          : section === "exits"
            ? "Exits"
            : section === "pay-advances"
              ? "Pay advances"
              : section === "payments" ? "Payments" : "More";

  function selectSection(next: ApprovalSection) {
    setSection(next);
    setOthersOpen(false);
  }

  function selectReporteeScope(scope: ReporteeScope) {
    if (scope === reporteeScope) return;
    setError("");
    setNotice("");
    setReporteeScope(scope);
  }

  function attendanceKey(approval: AttendanceApproval, queue: "manager" | "hr") { return `attendance:${queue}:${approval.id}`; }

  function renderAttendanceRow(approval: AttendanceApproval, queue: "manager" | "hr") {
    return (
      <ApprovalRow
        badge={<span className="dx-approval-badge">{displayDate(approval.attendanceDate)}</span>}
        eyebrow={`${regularizationReasonLabel(approval.reasonCode)} · ${approval.stepName}`}
        key={attendanceKey(approval, queue)}
        meta={`${approval.workerCode || "—"} · ${profileLabel(approval.profileType)}`}
        name={personWithLocation(approval.workerName, approval.stationName, approval.stationCode)}
        onReview={() => setActiveKey(attendanceKey(approval, queue))}
        saving={saving}
      />
    );
  }

  function renderAttendanceCard(approval: AttendanceApproval, queue: "manager" | "hr") {
    const noteRequired = queue === "hr";
    const personName = personWithLocation(approval.workerName, approval.stationName, approval.stationCode);
    return (
      <ApprovalModal onClose={closeModal} title={personName}>
        <ApprovalHead
          badge={<span className="dx-approval-badge">{displayDate(approval.attendanceDate)}</span>}
          eyebrow={`${regularizationReasonLabel(approval.reasonCode)} · ${approval.stepName}`}
          meta={`${approval.workerCode || "—"} · ${profileLabel(approval.profileType)}`}
          name={personName}
        />
        <div className="dx-approval-time-grid">
          <div>
            <small>Current record</small>
            <p><span>IN</span><strong>{displayTime(approval.currentInTime)}</strong></p>
            <p><span>OUT</span><strong>{displayTime(approval.currentOutTime)}</strong></p>
            <p><span>WORK</span><strong>{regularizationWorkHoursLabel(approval.currentInTime, approval.currentOutTime)}</strong></p>
          </div>
          <div className="requested">
            <small>Requested</small>
            <p><span>IN</span><strong>{displayTime(approval.requestedInTime)}</strong></p>
            <p><span>OUT</span><strong>{displayTime(approval.requestedOutTime)}</strong></p>
            <p><span>WORK</span><strong>{regularizationWorkHoursLabel(
              approval.requestedInTime || approval.currentInTime,
              approval.requestedOutTime || approval.currentOutTime
            )}</strong></p>
          </div>
        </div>
        {approval.remarks ? <p className="dx-approval-inline-note">{approval.remarks}</p> : null}
        {approval.evidenceUrl ? (
          <div className="dx-approval-evidence compact">
            <ConnectAttachmentViewer
              files={[{ label: "CCTV proof", url: approval.evidenceUrl }]}
              title={`${approval.workerName} · CCTV proof`}
              trigger={<span className="dx-approval-evidence-photo" aria-label="View CCTV proof"><img alt="" src={approval.evidenceUrl} /><Camera /></span>}
            />
            <div className="dx-approval-evidence-copy">
              <p className="dx-approval-evidence-note">Workplace CCTV proof attached</p>
              <div className="dx-approval-evidence-foot">
                <small>Submitted {dateTime(approval.createdAt)}</small>
                <ConnectAttachmentViewer
                  files={[{ label: "CCTV proof", url: approval.evidenceUrl }]}
                  title={`${approval.workerName} · CCTV proof`}
                  trigger={<><FileText />Open proof</>}
                />
              </div>
            </div>
          </div>
        ) : (
          <p className="dx-approval-inline-note warn">Proof missing — approval will be blocked until evidence is available.</p>
        )}
        <ApprovalJourneyCell journey={approval.journey} submittedAt={approval.createdAt} submittedBy={approval.workerName} currentStep={approval.stepName} />
        <PreviousReturnCell previousReturn={approval.previousReturn} />
        <ApprovalNote
          id={approval.requestId}
          notes={notes}
          onChange={(value) => setNote(approval.requestId, value)}
          placeholder={noteRequired ? "Required when returning or rejecting" : "Note for worker (required when returning)"}
        />
        {queue === "hr" ? (
          <ApprovalToolbar
            onApprove={() => void act(() => decideAttendance(approval.requestId, "approved", "hr"))}
            onReject={() => void act(() => decideAttendance(approval.requestId, "rejected", "hr"))}
            onReturn={() => void act(() => decideAttendance(approval.requestId, "returned", "hr"))}
            saving={saving}
          />
        ) : (
          <ApprovalToolbar
            onApprove={() => void act(() => decideAttendance(approval.requestId, "approved", "manager"))}
            onReject={() => void act(() => decideAttendance(approval.requestId, "rejected", "manager"))}
            onReturn={() => void act(() => decideAttendance(approval.requestId, "returned", "manager"))}
            saving={saving}
          />
        )}
      </ApprovalModal>
    );
  }

  return (
    <section className="dx-approval-inbox">
      <header className="dx-approval-header">
        <div className="dx-page-intro">
          <small>Team requests</small>
          <h1>Approval inbox</h1>
          <p>Review requests, check the details, and keep your team moving.</p>
        </div>
        <div className="dx-approval-header-actions">
          <span className="dx-approval-pending"><span aria-hidden="true" />{loading ? "Updating inbox" : `${pendingCount} awaiting review`}</span>
          <button aria-label="Refresh approvals" className="dx-approval-refresh" disabled={loading || saving} onClick={() => void load()} type="button"><RotateCcw /></button>
        </div>
      </header>
      <div className="dx-approval-scope">
        <div aria-label="Choose reportee view" className="dx-approval-scope-switch" role="group">
          <button
            aria-pressed={reporteeScope === "immediate"}
            className={reporteeScope === "immediate" ? "active" : ""}
            onClick={() => selectReporteeScope("immediate")}
            type="button"
          >
            Immediate reportees
          </button>
          <button
            aria-pressed={reporteeScope === "team"}
            className={reporteeScope === "team" ? "active" : ""}
            onClick={() => selectReporteeScope("team")}
            type="button"
          >
            Entire team
          </button>
        </div>
        <p>{reporteeScope === "immediate"
          ? "Only requests assigned to you. Open Entire team to see pending items waiting with managers below you."
          : "Your assigned requests plus pending items waiting with managers in your reporting team."}</p>
      </div>
    {error ? <div className="dx-alert error">{error}</div> : null}
    {notice ? <div className="dx-alert success">{notice}</div> : null}
      <nav aria-label="Approval sections" className="dx-approval-tabs">
        <div className="dx-approval-tabs-primary">
          <button aria-pressed={section === "attendance"} className={section === "attendance" ? "active" : ""} onClick={() => selectSection("attendance")} type="button">
            <CalendarClock />Attendance<span>{attendanceCount}</span>
          </button>
          <button aria-pressed={section === "rosters"} className={section === "rosters" ? "active" : ""} onClick={() => selectSection("rosters")} type="button">
            <CalendarDays />Rosters<span>{rosterCount}</span>
          </button>
          <button aria-pressed={section === "location-integrity"} className={section === "location-integrity" ? "active" : ""} onClick={() => selectSection("location-integrity")} type="button">
            <MapPin />Location<span>{supportPackages.length}</span>
          </button>
          <div className={`dx-approval-others${othersOpen ? " open" : ""}`} ref={othersRef}>
            <button
              aria-expanded={othersOpen}
              className={othersActive ? "active" : ""}
              onClick={() => setOthersOpen((current) => !current)}
              type="button"
            >
              <span className="dx-approval-other-label">{othersLabel}</span><span>{othersCount}</span><ChevronDown />
            </button>
            {othersOpen ? (
              <div aria-label="More approval categories" className="dx-approval-others-menu" role="group">
                <button aria-pressed={section === "time-off"} className={section === "time-off" ? "active" : ""} onClick={() => selectSection("time-off")} type="button">
                  Time off<span>{leaveApprovals.length}</span>
                </button>
                <button aria-pressed={section === "reimbursements"} className={section === "reimbursements" ? "active" : ""} onClick={() => selectSection("reimbursements")} type="button">
                  Reimbursements<span>{reimbursementCount}</span>
                </button>
                <button aria-pressed={section === "wfh"} className={section === "wfh" ? "active" : ""} onClick={() => selectSection("wfh")} type="button">
                  WFH<span>{wfhCount}</span>
                </button>
                <button aria-pressed={section === "business-trip"} className={section === "business-trip" ? "active" : ""} onClick={() => selectSection("business-trip")} type="button">
                  Business trip<span>{businessTripCount}</span>
                </button>
                <button aria-pressed={section === "exits"} className={section === "exits" ? "active" : ""} onClick={() => selectSection("exits")} type="button">
                  Exits<span>{exitCount}</span>
                </button>
                <button aria-pressed={section === "pay-advances"} className={section === "pay-advances" ? "active" : ""} onClick={() => selectSection("pay-advances")} type="button">
                  Pay advances<span>{payAdvanceApprovals.length}</span>
                </button>
                <button aria-pressed={section === "payments"} className={section === "payments" ? "active" : ""} onClick={() => selectSection("payments")} type="button">
                  Payments<span>{paymentApprovals.length}</span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </nav>
    {loading ? <div className="dx-loader"><span /><small>Loading approvals…</small></div> : null}

      {!loading && section === "time-off" ? (
        <div className="dx-approval-list">
          {leaveApprovals.length ? leaveApprovals.map((approval) => (
            <ApprovalRow
              badge={<span className="dx-approval-badge">{approval.days} day{approval.days === 1 ? "" : "s"}</span>}
              eyebrow={`${approval.leaveType} · ${approval.stepName}`}
              key={approval.id}
              meta={`${approval.requesterCode || "—"} · ${profileLabel(approval.profileType)}`}
              name={personWithLocation(approval.requesterName, approval.stationName, approval.stationCode)}
              onReview={() => setActiveKey(`time-off:${approval.id}`)}
              saving={saving}
            />
          )) : (
            <div className="dx-empty"><Clock3 /><strong>No time-off approvals</strong><small>No time-off steps assigned to you are waiting.</small></div>
          )}
          {(() => {
            const id = activeKey?.match(/^time-off:(.+)$/)?.[1];
            const approval = id ? leaveApprovals.find((item) => item.id === id) : undefined;
            if (!approval) return null;
            const personName = personWithLocation(approval.requesterName, approval.stationName, approval.stationCode);
            return (
              <ApprovalModal onClose={closeModal} title={personName}>
                <ApprovalHead
                  badge={<span className="dx-approval-badge">{approval.days} day{approval.days === 1 ? "" : "s"}</span>}
                  eyebrow={`${approval.leaveType} · ${approval.stepName}`}
                  meta={`${approval.requesterCode || "—"} · ${profileLabel(approval.profileType)}`}
                  name={personName}
                />
                <dl className="dx-approval-facts">
                  <div><dt>Dates</dt><dd>{displayDate(approval.startDate)}{approval.endDate !== approval.startDate ? ` – ${displayDate(approval.endDate)}` : ""}</dd></div>
                  <div><dt>Reason</dt><dd>{approval.reason}</dd></div>
                </dl>
                <ApprovalJourneyCell journey={approval.journey} submittedAt={approval.requestedAt} submittedBy={approval.requesterName} currentStep={approval.stepName} />
                <ApprovalNote id={approval.requestId} notes={notes} onChange={(value) => setNote(approval.requestId, value)} placeholder="Note for worker (optional)" />
                <ApprovalToolbar
                  onApprove={() => void act(() => decideLeave(approval.requestId, "approved"))}
                  onReject={() => void act(() => decideLeave(approval.requestId, "rejected"))}
                  saving={saving}
                  showReturn={false}
                />
              </ApprovalModal>
            );
          })()}
        </div>
      ) : null}

      {!loading && section === "wfh" ? (
        <div className="dx-approval-list">
          {wfhApprovals.length ? (
            <>
              <header className="dx-approval-section-head">
                <strong>Reporting manager</strong>
                <span>{wfhApprovals.length} pending</span>
              </header>
              {wfhApprovals.map((approval) => (
                <ApprovalRow
                  badge={<span className="dx-approval-badge">{approval.days} day{approval.days === 1 ? "" : "s"}</span>}
                  eyebrow={`${approval.requestNo} · ${approval.stepName}`}
                  key={approval.id}
                  meta={`${approval.requesterCode || "—"} · ${profileLabel(approval.profileType)}`}
                  name={personWithLocation(approval.requesterName, approval.stationName, approval.stationCode)}
                  onReview={() => setActiveKey(`wfh:manager:${approval.id}`)}
                  saving={saving}
                />
              ))}
            </>
          ) : null}
          {wfhHrApprovals.length ? (
            <>
              <header className="dx-approval-section-head">
                <strong>Workforce finalization</strong>
                <span>{wfhHrApprovals.length} pending</span>
              </header>
              {wfhHrApprovals.map((approval) => (
                <ApprovalRow
                  badge={<span className="dx-approval-badge">{approval.days} day{approval.days === 1 ? "" : "s"}</span>}
                  eyebrow={`${approval.requestNo} · WFH request`}
                  key={`hr:${approval.id}`}
                  meta={`${approval.requesterCode || "—"} · ${profileLabel(approval.profileType)}`}
                  name={personWithLocation(approval.requesterName, approval.stationName, approval.stationCode)}
                  onReview={() => setActiveKey(`wfh:hr:${approval.id}`)}
                  saving={saving}
                />
              ))}
            </>
          ) : null}
          {!wfhApprovals.length && !wfhHrApprovals.length ? (
            <div className="dx-empty"><Home /><strong>No WFH approvals</strong><small>No work-from-home steps or Workforce finalizations in your reporting scope are waiting.</small></div>
          ) : null}
          {(() => {
            const match = activeKey?.match(/^wfh:(manager|hr):(.+)$/);
            if (!match) return null;
            const [, queue, id] = match;
            const approval = (queue === "hr" ? wfhHrApprovals : wfhApprovals).find((item) => item.id === id);
            if (!approval) return null;
            const personName = personWithLocation(approval.requesterName, approval.stationName, approval.stationCode);
            return (
              <ApprovalModal onClose={closeModal} title={personName}>
                <ApprovalHead
                  badge={<span className="dx-approval-badge">{approval.days} day{approval.days === 1 ? "" : "s"}</span>}
                  eyebrow={queue === "hr" ? `${approval.requestNo} · WFH request` : `${approval.requestNo} · ${approval.stepName}`}
                  meta={`${approval.requesterCode || "—"} · ${profileLabel(approval.profileType)}`}
                  name={personName}
                />
                <dl className="dx-approval-facts">
                  <div><dt>Dates</dt><dd>{displayDate(approval.startDate)}{approval.endDate !== approval.startDate ? ` – ${displayDate(approval.endDate)}` : ""}</dd></div>
                  <div><dt>Reason</dt><dd>{approval.reason}</dd></div>
                  {queue === "hr" && approval.managerName ? <div><dt>Manager</dt><dd>{approval.managerName}{approval.managerNote ? ` · ${approval.managerNote}` : ""}</dd></div> : null}
                </dl>
                <ApprovalJourneyCell journey={approval.journey} submittedAt={approval.requestedAt} submittedBy={approval.requesterName} currentStep={approval.stepName} />
                <TimeOffAttachmentLink attachment={approval.attachment} />
                <ApprovalNote id={`wfh:${approval.requestId}`} notes={notes} onChange={(value) => setNote(`wfh:${approval.requestId}`, value)} placeholder="Note for worker (required when returning)" />
                {queue === "hr" ? (
                  <ApprovalToolbar
                    onApprove={() => void act(() => decideWfh(approval.requestId, "approved", "hr"))}
                    onReject={() => void act(() => decideWfh(approval.requestId, "rejected", "hr"))}
                    onReturn={() => void act(() => decideWfh(approval.requestId, "returned", "hr"))}
                    saving={saving}
                  />
                ) : (
                  <ApprovalToolbar
                    onApprove={() => void act(() => decideWfh(approval.requestId, "approved", "manager"))}
                    onReject={() => void act(() => decideWfh(approval.requestId, "rejected", "manager"))}
                    onReturn={() => void act(() => decideWfh(approval.requestId, "returned", "manager"))}
                    saving={saving}
                  />
                )}
              </ApprovalModal>
            );
          })()}
        </div>
      ) : null}

      {!loading && section === "business-trip" ? (
        <div className="dx-approval-list">
          {businessTripApprovals.length ? (
            <>
              <header className="dx-approval-section-head">
                <strong>Reporting manager</strong>
                <span>{businessTripApprovals.length} pending</span>
              </header>
              {businessTripApprovals.map((approval) => (
                <ApprovalRow
                  badge={<span className="dx-approval-badge">{approval.days} day{approval.days === 1 ? "" : "s"}</span>}
                  eyebrow={`${approval.requestNo} · ${approval.stepName}`}
                  key={approval.id}
                  meta={`${approval.requesterCode || "—"} · ${profileLabel(approval.profileType)}`}
                  name={personWithLocation(approval.requesterName, approval.stationName, approval.stationCode)}
                  onReview={() => setActiveKey(`business-trip:manager:${approval.id}`)}
                  saving={saving}
                />
              ))}
            </>
          ) : null}
          {businessTripHrApprovals.length ? (
            <>
              <header className="dx-approval-section-head">
                <strong>Workforce finalization</strong>
                <span>{businessTripHrApprovals.length} pending</span>
              </header>
              {businessTripHrApprovals.map((approval) => (
                <ApprovalRow
                  badge={<span className="dx-approval-badge">{approval.days} day{approval.days === 1 ? "" : "s"}</span>}
                  eyebrow={`${approval.requestNo} · Present · Business trip`}
                  key={`hr:${approval.id}`}
                  meta={`${approval.requesterCode || "—"} · ${profileLabel(approval.profileType)}`}
                  name={personWithLocation(approval.requesterName, approval.stationName, approval.stationCode)}
                  onReview={() => setActiveKey(`business-trip:hr:${approval.id}`)}
                  saving={saving}
                />
              ))}
            </>
          ) : null}
          {!businessTripApprovals.length && !businessTripHrApprovals.length ? (
            <div className="dx-empty"><MapPinned /><strong>No business trip approvals</strong><small>No business-trip steps or Workforce finalizations in your reporting scope are waiting.</small></div>
          ) : null}
          {(() => {
            const match = activeKey?.match(/^business-trip:(manager|hr):(.+)$/);
            if (!match) return null;
            const [, queue, id] = match;
            const approval = (queue === "hr" ? businessTripHrApprovals : businessTripApprovals).find((item) => item.id === id);
            if (!approval) return null;
            const personName = personWithLocation(approval.requesterName, approval.stationName, approval.stationCode);
            return (
              <ApprovalModal onClose={closeModal} title={personName}>
                <ApprovalHead
                  badge={<span className="dx-approval-badge">{approval.days} day{approval.days === 1 ? "" : "s"}</span>}
                  eyebrow={queue === "hr" ? `${approval.requestNo} · Present · Business trip` : `${approval.requestNo} · ${approval.stepName}`}
                  meta={`${approval.requesterCode || "—"} · ${profileLabel(approval.profileType)}`}
                  name={personName}
                />
                <dl className="dx-approval-facts">
                  <div><dt>Dates</dt><dd>{displayDate(approval.startDate)}{approval.endDate !== approval.startDate ? ` – ${displayDate(approval.endDate)}` : ""}</dd></div>
                  <div><dt>Reason</dt><dd>{approval.reason}</dd></div>
                  {queue === "hr" && approval.managerName ? <div><dt>Manager</dt><dd>{approval.managerName}{approval.managerNote ? ` · ${approval.managerNote}` : ""}</dd></div> : null}
                </dl>
                <ApprovalJourneyCell journey={approval.journey} submittedAt={approval.requestedAt} submittedBy={approval.requesterName} currentStep={approval.stepName} />
                <TimeOffAttachmentLink attachment={approval.attachment} />
                <ApprovalNote id={`business-trip:${approval.requestId}`} notes={notes} onChange={(value) => setNote(`business-trip:${approval.requestId}`, value)} placeholder="Note for worker (required when returning)" />
                {queue === "hr" ? (
                  <ApprovalToolbar
                    onApprove={() => void act(() => decideBusinessTrip(approval.requestId, "approved", "hr"))}
                    onReject={() => void act(() => decideBusinessTrip(approval.requestId, "rejected", "hr"))}
                    onReturn={() => void act(() => decideBusinessTrip(approval.requestId, "returned", "hr"))}
                    saving={saving}
                  />
                ) : (
                  <ApprovalToolbar
                    onApprove={() => void act(() => decideBusinessTrip(approval.requestId, "approved", "manager"))}
                    onReject={() => void act(() => decideBusinessTrip(approval.requestId, "rejected", "manager"))}
                    onReturn={() => void act(() => decideBusinessTrip(approval.requestId, "returned", "manager"))}
                    saving={saving}
                  />
                )}
              </ApprovalModal>
            );
          })()}
        </div>
      ) : null}

      {!loading && section === "attendance" ? (
        <div className="dx-approval-list">
          {attendanceApprovals.length ? (
            <>
              <header className="dx-approval-section-head">
                <strong>Reporting manager</strong>
                <span>{attendanceApprovals.length} pending</span>
              </header>
              {attendanceApprovals.map((approval) => renderAttendanceRow(approval, "manager"))}
            </>
          ) : null}
          {attendanceHrApprovals.length ? (
            <>
              <header className="dx-approval-section-head">
                <strong>Workforce finalization</strong>
                <span>{attendanceHrApprovals.length} pending</span>
              </header>
              {attendanceHrApprovals.map((approval) => renderAttendanceRow(approval, "hr"))}
            </>
          ) : null}
          {!attendanceApprovals.length && !attendanceHrApprovals.length ? (
            <div className="dx-empty"><CalendarClock /><strong>No attendance regularizations</strong><small>No manager steps or Workforce finalizations in your attendance scope are waiting.</small></div>
          ) : null}
          {(() => {
            const match = activeKey?.match(/^attendance:(manager|hr):(.+)$/);
            if (!match) return null;
            const [, queue, id] = match;
            const list = queue === "hr" ? attendanceHrApprovals : attendanceApprovals;
            const approval = list.find((item) => item.id === id);
            return approval ? renderAttendanceCard(approval, queue as "manager" | "hr") : null;
          })()}
        </div>
      ) : null}

      {!loading && section === "rosters" ? (
        <div className="dx-approval-list">
          {rosterSwapApprovals.length ? rosterSwapApprovals.map((approval) => (
            <ApprovalRow
              badge={<span className="dx-approval-badge">Swap</span>}
              eyebrow={`Shift swap · ${displayDate(approval.rosterDate)}`}
              key={`swap:${approval.id}`}
              meta={`${approval.requesterCode || "—"} ↔ ${approval.partnerCode || "—"}`}
              name={`${approval.requesterName} ↔ ${approval.partnerName}`}
              onReview={() => setActiveKey(`roster-swap:${approval.id}`)}
              saving={saving}
            />
          )) : null}
          {rosterApprovals.length ? rosterApprovals.map((approval) => (
            <ApprovalRow
              badge={<span className="dx-approval-badge">Rev {approval.revision}</span>}
              eyebrow={`${approval.stationCode} · ${rosterStageLabel(approval.stageType)}`}
              key={approval.id}
              meta={approval.preview?.status === "ready" ? `${approval.preview.changedCells} changed day${approval.preview.changedCells === 1 ? "" : "s"} · ${approval.preview.affectedPeople} ${approval.preview.affectedPeople === 1 ? "person" : "people"} · Step ${approval.stageNumber}` : `${approval.rowCount} roster cell${approval.rowCount === 1 ? "" : "s"} · Step ${approval.stageNumber}`}
              name={`${approval.stationCode} roster · ${displayDate(approval.effectiveFrom)} – ${displayDate(approval.periodEnd)}`}
              onReview={() => setActiveKey(`roster:${approval.id}`)}
              saving={saving}
            />
          )) : null}
          {returnedRosters.length ? returnedRosters.map((item) => (
            <ApprovalRow
              badge={<span className="dx-approval-badge status-returned">Returned</span>}
              eyebrow={`${item.stationCode} · v${item.revisionNo}`}
              key={item.planId}
              meta={`Updated ${dateTime(item.updatedAt)} · edit shifts here, then resubmit`}
              name={item.name || `${item.stationName || item.stationCode} weekly roster`}
              onReview={() => setActiveKey(`roster-returned:${item.planId}`)}
              saving={saving}
            />
          )) : null}
          {!rosterSwapApprovals.length && !rosterApprovals.length && !returnedRosters.length ? (
            <div className="dx-empty"><ArrowLeftRight /><strong>No roster approvals</strong><small>Shift swaps and weekly roster changes assigned to you will appear here.</small></div>
          ) : null}
          {(() => {
            const swapId = activeKey?.match(/^roster-swap:(.+)$/)?.[1];
            const approval = swapId ? rosterSwapApprovals.find((item) => item.id === swapId) : undefined;
            if (!approval) return null;
            return (
              <ApprovalModal onClose={closeModal} title={`${approval.requesterName} ↔ ${approval.partnerName}`}>
                <ApprovalHead
                  badge={<span className="dx-approval-badge">Swap</span>}
                  eyebrow={`Shift swap · ${displayDate(approval.rosterDate)}`}
                  meta={`${approval.requesterCode || "—"} ↔ ${approval.partnerCode || "—"}`}
                  name={`${approval.requesterName} ↔ ${approval.partnerName}`}
                />
                <dl className="dx-approval-facts">
                  <div><dt>Exchange</dt><dd>{rosterSwapShiftLabel(approval.requesterShift, approval.requesterDayType)} ↔ {rosterSwapShiftLabel(approval.partnerShift, approval.partnerDayType)}</dd></div>
                  <div><dt>Requested</dt><dd>{dateTime(approval.requestedAt)}</dd></div>
                  {approval.requesterNote ? <div><dt>Requester note</dt><dd>{approval.requesterNote}</dd></div> : null}
                  {approval.partnerNote ? <div><dt>Partner note</dt><dd>{approval.partnerNote}</dd></div> : null}
                </dl>
                <ApprovalJourneyCell journey={approval.journey} submittedAt={approval.requestedAt} submittedBy={approval.requesterName} currentStep="Manager approval" />
                <ApprovalNote id={approval.id} notes={notes} onChange={(value) => setNote(approval.id, value)} placeholder="Note for colleagues (optional)" />
                <ApprovalToolbar
                  onApprove={() => void act(() => decideRosterSwap(approval.id, "approved"))}
                  onReject={() => void act(() => decideRosterSwap(approval.id, "rejected"))}
                  saving={saving}
                  showReturn={false}
                />
              </ApprovalModal>
            );
          })()}
          {(() => {
            const rosterId = activeKey?.match(/^roster:(.+)$/)?.[1];
            const approval = rosterId ? rosterApprovals.find((item) => item.id === rosterId) : undefined;
            if (!approval) return null;
            return (
              <ApprovalModal onClose={closeModal} title={`${approval.stationCode} roster · ${displayDate(approval.effectiveFrom)} – ${displayDate(approval.periodEnd)}`} wide>
                <ApprovalHead
                  badge={<span className="dx-approval-badge">Rev {approval.revision}</span>}
                  eyebrow={`${approval.stationCode} · ${rosterStageLabel(approval.stageType)}`}
                  meta={`${approval.rowCount} roster cell${approval.rowCount === 1 ? "" : "s"} · Step ${approval.stageNumber}`}
                  name={`${approval.stationCode} roster · ${displayDate(approval.effectiveFrom)} – ${displayDate(approval.periodEnd)}`}
                />
                <dl className="dx-approval-facts">
                  <div><dt>Station</dt><dd>{approval.stationCode}{approval.stationName ? ` · ${approval.stationName}` : ""}</dd></div>
                  <div><dt>Effective week</dt><dd>{displayDate(approval.effectiveFrom)} – {displayDate(approval.periodEnd)}</dd></div>
                  <div><dt>Pattern</dt><dd>{approval.rosterKind === "recurring_weekly" ? "Recurring Monday–Sunday roster" : "One-week dated roster"}</dd></div>
                </dl>
                <ApprovalJourneyCell journey={approval.journey} submittedAt={approval.submittedAt} submittedBy={approval.journey?.submittedBy || "Roster owner"} currentStep={rosterStageLabel(approval.stageType)} />
                <RosterApprovalPreview approval={approval} account={account} />
                <PreviousReturnCell previousReturn={approval.previousReturn} />
                <ApprovalNote
                  id={approval.id}
                  notes={notes}
                  onChange={(value) => setNote(approval.id, value)}
                  placeholder="Required when returning or rejecting"
                />
                <ApprovalToolbar
                  onApprove={() => void act(() => decideRoster(approval, "approved"))}
                  onReject={() => void act(() => decideRoster(approval, "rejected"))}
                  onReturn={() => void act(() => decideRoster(approval, "returned"))}
                  approveDisabled={!approval.preview || approval.preview.status !== "ready"}
                  saving={saving}
                />
              </ApprovalModal>
            );
          })()}
          {(() => {
            const planId = activeKey?.match(/^roster-returned:(.+)$/)?.[1];
            const item = planId ? returnedRosters.find((entry) => entry.planId === planId) : undefined;
            if (!item) return null;
            return (
              <ApprovalModal onClose={closeModal} title={item.name || `${item.stationName || item.stationCode} weekly roster`}>
                <ApprovalHead
                  badge={<span className="dx-approval-badge status-returned">Returned</span>}
                  eyebrow={`${item.stationCode} · v${item.revisionNo}`}
                  meta={`Updated ${dateTime(item.updatedAt)} · edit shifts here, then resubmit`}
                  name={item.name || `${item.stationName || item.stationCode} weekly roster`}
                />
                <dl className="dx-approval-facts">
                  <div><dt>Week</dt><dd>{displayDate(item.periodStart)} – {displayDate(item.periodEnd)}</dd></div>
                  <div><dt>Return note</dt><dd>{item.returnedNote || "No note provided"}</dd></div>
                </dl>
                <ApprovalNote
                  id={item.planId}
                  notes={notes}
                  onChange={(value) => setNote(item.planId, value)}
                  placeholder="Optional resubmit note for approvers"
                />
                <div className="dx-approval-toolbar">
                  <button className="toolbar-return" disabled={saving} onClick={() => setEditingReturnedRosterId(item.planId)} type="button">
                    <CalendarDays />Edit shifts
                  </button>
                  <button className="toolbar-approve" disabled={saving} onClick={() => void act(() => resubmitReturnedRoster(item.planId))} type="button">
                    <Check />Send for approval
                  </button>
                </div>
                {editingReturnedRosterId === item.planId ? <ConnectReturnedRosterEditor account={account} planId={item.planId} onClose={() => { setEditingReturnedRosterId(null); void load(); }} /> : null}
              </ApprovalModal>
            );
          })()}
        </div>
      ) : null}

      {!loading && section === "location-integrity" ? (
        <div className="dx-approval-list">
          {supportPackages.length ? supportPackages.map((item) => (
            <ApprovalRow
              badge={<span className={`dx-approval-badge status-${item.status}`}>{statusLabel(item.status)}</span>}
              eyebrow={`Location check · ${displayDate(item.punchDate)}`}
              key={item.id}
              meta={`${item.workerCode || "—"} · ${profileLabel(item.profileType)}`}
              name={item.workerName}
              onReview={() => setActiveKey(`location:${item.id}`)}
              saving={saving}
            />
          )) : (
            <div className="dx-empty"><LocateFixed /><strong>No location checks</strong><small>No support packages from your {scopeName} are waiting.</small></div>
          )}
          {(() => {
            const id = activeKey?.match(/^location:(.+)$/)?.[1];
            const item = id ? supportPackages.find((entry) => entry.id === id) : undefined;
            if (!item) return null;
            return (
              <ApprovalModal onClose={closeModal} title={item.workerName}>
                <ApprovalHead
                  badge={<span className={`dx-approval-badge status-${item.status}`}>{statusLabel(item.status)}</span>}
                  eyebrow={`Location check · ${displayDate(item.punchDate)}`}
                  meta={`${item.workerCode || "—"} · ${profileLabel(item.profileType)}`}
                  name={item.workerName}
                />
                <div className="dx-approval-evidence">
                  {item.selfieUrl ? (
                    <ConnectAttachmentViewer
                      files={[{ label: "Support selfie", url: item.selfieUrl }]}
                      title={`${item.workerName} · Support selfie`}
                      trigger={<span className="dx-approval-evidence-photo" aria-label="View support selfie"><img alt="" src={item.selfieUrl} /><Camera /></span>}
                    />
                  ) : (
                    <div aria-hidden="true" className="dx-approval-evidence-photo missing"><Camera /></div>
                  )}
                  <div className="dx-approval-evidence-copy">
                    <p className="dx-approval-evidence-coords">
                      <LocateFixed />
                      <span>{item.lat.toFixed(5)}, {item.lng.toFixed(5)}{item.accuracyM == null ? "" : ` · ±${Math.round(item.accuracyM)}m`}</span>
                    </p>
                    <p className="dx-approval-evidence-note">{item.remarks || "Selfie and GPS submitted outside station"}</p>
                    <div className="dx-approval-evidence-foot">
                      <small>{item.receivedAt ? dateTime(item.receivedAt) : "Awaiting receipt"}</small>
                      <a href={`https://www.google.com/maps?q=${item.lat},${item.lng}`} rel="noreferrer" target="_blank"><MapPin />Map</a>
                    </div>
                  </div>
                </div>
                <ApprovalJourneyCell journey={item.journey} submittedAt={item.receivedAt} submittedBy={item.workerName} currentStep="Location review" />
                <PreviousReturnCell previousReturn={item.previousReturn} />
                <ApprovalNote id={item.id} notes={notes} onChange={(value) => setNote(item.id, value)} placeholder="Note for worker (optional)" />
                <ApprovalToolbar
                  onApprove={() => void act(() => decideSupportPackage(item.id, "approved"))}
                  onReject={() => void act(() => decideSupportPackage(item.id, "rejected"))}
                  onReturn={() => void act(() => decideSupportPackage(item.id, "returned"))}
                  saving={saving}
                />
              </ApprovalModal>
            );
          })()}
        </div>
      ) : null}

      {!loading && section === "pay-advances" ? (
        <div className="dx-approval-list">
          {payAdvanceApprovals.map(approval => <ApprovalRow key={approval.id}
            badge={<span className="dx-approval-badge">{money(approval.requestedAmount)}</span>}
            eyebrow={`${approval.requestNumber} · ${approval.stepName}`}
            name={personWithLocation(approval.workerName, approval.stationName, approval.stationCode)}
            meta={approval.workerCode || "Pay advance"} saving={saving}
            onReview={() => { setPayAdvanceError(""); setActiveKey(`pay-advance:${approval.id}`); }} />)}
          {reporteeScope === "team" && payAdvanceOversight.length ? <section className="dx-expense-oversight">
            <header>
              <span>
                <strong>All team · pay advances</strong>
                <small>Waiting with a manager below you. You can still review and decide here — these do not appear in Immediate reportees.</small>
              </span>
              <em>{payAdvanceOversight.length} pending</em>
            </header>
            <div>
              {payAdvanceOversight.map((approval) => (
                <ApprovalRow
                  key={`pay-oversight-${approval.id}`}
                  badge={<span className="dx-approval-badge">{money(approval.requestedAmount)}</span>}
                  eyebrow={`${approval.requestNumber} · Team · ${approval.stepName}`}
                  meta={approval.workerCode || "Pay advance"}
                  name={personWithLocation(approval.workerName, approval.stationName, approval.stationCode)}
                  saving={saving}
                  onReview={() => { setPayAdvanceError(""); setActiveKey(`pay-advance-team:${approval.id}`); }}
                />
              ))}
            </div>
          </section> : null}
          {!payAdvanceApprovals.length && !(reporteeScope === "team" && payAdvanceOversight.length) ? (
            <div className="dx-empty"><Clock3 /><strong>No pay advances waiting</strong><small>No pay advance approval steps are assigned to you right now.</small></div>
          ) : null}
          {(() => {
            const assigned = activeKey?.startsWith("pay-advance:")
              ? payAdvanceApprovals.find((item) => activeKey === `pay-advance:${item.id}`)
              : null;
            const team = activeKey?.startsWith("pay-advance-team:")
              ? payAdvanceOversight.find((item) => activeKey === `pay-advance-team:${item.id}`)
              : null;
            const approval = assigned ?? team;
            if (!approval) return null;
            const fromTeam = Boolean(team);
            const personName = personWithLocation(approval.workerName, approval.stationName, approval.stationCode);
            return <ApprovalModal onClose={closeModal} title={personName} compactAdvance>
              <ApprovalHead
                eyebrow={fromTeam ? `All team · ${approval.stepName}` : `Pay advance · ${approval.stepName}`}
                name={personName}
                meta={`${approval.requestNumber} · ${approval.workerCode}`}
                badge={<span className="dx-approval-badge">Requested <strong>{money(approval.requestedAmount)}</strong></span>}
              />
              {fromTeam ? (
                <p className="subtle" style={{ marginTop: 0 }}>
                  Assigned to a manager on your reporting line. Acting here takes over that step.
                </p>
              ) : null}
              <ConnectPayAdvanceReview key={`${account.id}:${approval.requestId}`} accountId={account.id} profileType={account.profileType} approval={approval}>
              <div className="dx-approval-finance-terms">
                <label className="dx-approval-note-field">Approved amount
                  <input aria-label="Approved amount" type="number" min="0.01" step="0.01"
                    max={approval.stepType === "finance" ? approval.maxEligibleAmount ?? undefined : approval.requestedAmount}
                    value={payAdvanceTerms[approval.id]?.amount ?? approval.approvedAmount ?? approval.requestedAmount}
                    onChange={event => setPayAdvanceTerms(current => ({ ...current, [approval.id]: { amount: event.target.value, installments: current[approval.id]?.installments ?? String(approval.installments) } }))} />
                </label>
                {approval.stepType === "finance" ? <label className="dx-approval-note-field">Recovery installments
                  <input aria-label="Recovery installments" type="number" min="1" max="12" step="1"
                    value={payAdvanceTerms[approval.id]?.installments ?? approval.installments}
                    onChange={event => setPayAdvanceTerms(current => ({ ...current, [approval.id]: { amount: current[approval.id]?.amount ?? String(approval.approvedAmount ?? approval.requestedAmount), installments: event.target.value } }))} />
                </label> : null}
              </div>
              <ApprovalNote id={approval.id} notes={notes} onChange={value => setNote(approval.id, value)} placeholder="Optional for approval; required for return or rejection" />
              </ConnectPayAdvanceReview>
              {payAdvanceError ? <p className="dx-error" role="alert">{payAdvanceError}</p> : null}
              <ApprovalToolbar saving={saving}
                onApprove={() => void decidePayAdvance(approval, "approved")}
                onReturn={() => void decidePayAdvance(approval, "returned")}
                onReject={() => void decidePayAdvance(approval, "rejected")} />
            </ApprovalModal>;
          })()}
        </div>
      ) : null}

      {!loading && section === "payments" ? (
        <div className="dx-approval-list">
          {paymentApprovals.map(approval => <ApprovalRow key={approval.id}
            badge={<span className="dx-approval-badge">{money(approval.amountRequested ?? approval.amount)}</span>}
            eyebrow={`${approval.requestNo} · ${approval.paymentHeadName}`} name={approval.requesterName || "Team member"}
            meta={approval.locationCode || "Payment request"} saving={saving}
            onReview={() => { setError(""); setActiveKey(`payment:${approval.id}`); }} />)}
          {!paymentApprovals.length ? <div className="dx-empty"><Clock3 /><strong>No payments waiting</strong><small>No payment requests are assigned to you right now.</small></div> : null}
          {(() => {
            const approval = paymentApprovals.find(item => activeKey === `payment:${item.id}`);
            if (!approval) return null;
            return <ApprovalModal onClose={closeModal} title={approval.requesterName || "Payment request"}>
              <ApprovalHead eyebrow={`Payment · ${approval.paymentHeadName}`} name={approval.requesterName || "Team member"}
                meta={`${approval.requestNo} · ${approval.locationCode || "-"}`} badge={<span className="dx-approval-badge">{money(approval.amountRequested ?? approval.amount)}</span>} />
              <dl className="dx-approval-facts">
                <div><dt>Amount</dt><dd>{money(approval.amountRequested ?? approval.amount)}</dd></div>
                <div><dt>Location</dt><dd>{approval.locationCode || "-"}</dd></div>
                <div><dt>Payment head</dt><dd>{approval.paymentHeadName}</dd></div>
                {approval.remarks ? <div><dt>Remarks</dt><dd>{approval.remarks}</dd></div> : null}
                {approval.attachmentCount ? <div><dt>Attachments</dt><dd>{approval.attachmentCount} file{approval.attachmentCount === 1 ? "" : "s"} - view in Ops for details</dd></div> : null}
              </dl>
              <ApprovalNote id={approval.id} notes={notes} onChange={value => setNote(approval.id, value)} placeholder="Add remarks (required for return or reject)" />
              <ApprovalToolbar saving={saving}
                onApprove={() => void decidePayment(approval.id, "approved")}
                onReturn={() => void decidePayment(approval.id, "returned")}
                onReject={() => void decidePayment(approval.id, "rejected")} />
            </ApprovalModal>;
          })()}
        </div>
      ) : null}

      {!loading && section === "reimbursements" ? (
        <div className="dx-approval-list">
          {preRequestApprovals.map((approval) => (
            <ApprovalRow
              badge={<span className="dx-approval-badge">{approval.request.estimated_amount != null ? money(approval.request.estimated_amount) : "Request"}</span>}
              eyebrow={`${approval.request.request_no} · Pre-request · ${statusLabel(approval.assignee_role)}`}
              key={`pre-${approval.id}`}
              meta={approval.request.requesterCode || "—"}
              name={approval.request.requesterName}
              onReview={() => setActiveKey(`reimbursement-pre:${approval.request.id}`)}
              saving={saving}
            />
          ))}
          {reimbursements.map((approval) => {
            const items = approval.claim.hr_expense_items ?? [];
            const firstLine = items[0];
            const lineHint = firstLine
              ? `${expenseCategoryName(firstLine)}${firstLine.merchant || firstLine.description ? ` · ${expenseLineDetail(firstLine)}` : ""}${items.length > 1 ? ` · +${items.length - 1} more` : ""}`
              : null;
            return (
              <ApprovalRow
                badge={<span className="dx-approval-badge">{money(approval.claim.total_claimed)}</span>}
                eyebrow={`${approval.claim.claim_no} · Claim · ${approval.step_name}`}
                key={approval.id}
                meta={[approval.claim.requesterCode || null, approval.claim.purpose, lineHint].filter(Boolean).join(" · ")}
                name={approval.claim.requesterName}
                onReview={() => setActiveKey(`reimbursement-claim:${approval.claim.id}`)}
                saving={saving}
              />
            );
          })}
          <ReimbursementApprovalHistory account={account} />
          {reporteeScope === "team" && expenseOversight.length ? <section className="dx-expense-oversight">
            <header><span><strong>Organisation reimbursement visibility</strong><small>Read-only access · approval is available only when you are the assigned reporting-manager layer.</small></span><em>{expenseOversight.length} recent</em></header>
            <div>
              {expenseOversight.map((claim) => <ApprovalRow
                badge={<span className="dx-approval-badge">{money(claim.total_approved ?? claim.total_claimed)}</span>}
                eyebrow={`${claim.claim_no} · ${statusLabel(claim.status)}`}
                key={`oversight-${claim.id}`}
                meta={`${claim.requesterCode || "—"} · ${claim.purpose}`}
                name={claim.requesterName}
                onReview={() => void openExpenseOversight(claim.id)}
                saving={saving || expenseOversightLoadingId === claim.id}
              />)}
            </div>
          </section> : null}
          {reporteeScope === "team" && preRequestOversight.length ? <section className="dx-expense-oversight">
            <header><span><strong>All team · pre-request visibility</strong><small>Read-only here · approval happens only when you are this requester's reporting manager.</small></span><em>{preRequestOversight.length} recent</em></header>
            <div>
              {preRequestOversight.map((request) => <ApprovalRow
                badge={<span className="dx-approval-badge">{request.estimated_amount != null ? money(request.estimated_amount) : "Request"}</span>}
                eyebrow={`${request.request_no} · Pre-request · ${statusLabel(request.status)}`}
                key={`pre-oversight-${request.id}`}
                meta={`${request.requesterCode || "—"} · ${request.purpose}`}
                name={request.requesterName}
                readOnly
                saving={saving}
              />)}
            </div>
          </section> : null}
          {!preRequestApprovals.length && !reimbursements.length && !(reporteeScope === "team" && (expenseOversight.length || preRequestOversight.length)) ? (
            <div className="dx-empty"><Clock3 /><strong>No reimbursements waiting</strong><small>No reimbursement requests or claims are assigned to you right now.</small></div>
          ) : null}
          {(() => {
            const id = activeKey?.match(/^reimbursement-pre:(.+)$/)?.[1];
            const approval = id ? preRequestApprovals.find((entry) => entry.request.id === id) : undefined;
            if (!approval) return null;
            return (
              <ApprovalModal onClose={closeModal} title={approval.request.requesterName}>
                <ApprovalHead
                  badge={<span className="dx-approval-badge">{approval.request.estimated_amount != null ? money(approval.request.estimated_amount) : "Request"}</span>}
                  eyebrow={`${approval.request.request_no} · Pre-request · ${statusLabel(approval.assignee_role)}`}
                  meta={approval.request.requesterCode || "—"}
                  name={approval.request.requesterName}
                />
                <dl className="dx-approval-facts">
                  <div><dt>Purpose</dt><dd>{approval.request.purpose}</dd></div>
                  {approval.request.requesterCode ? <div><dt>Employee code</dt><dd>{approval.request.requesterCode}</dd></div> : null}
                  {(approval.request.trip_from || approval.request.trip_to) ? (
                    <div><dt>Period</dt><dd>{approval.request.trip_from ? displayDate(approval.request.trip_from) : "—"} – {approval.request.trip_to ? displayDate(approval.request.trip_to) : "—"}</dd></div>
                  ) : null}
                  {approval.request.notes ? <div><dt>Request note</dt><dd>{approval.request.notes}</dd></div> : null}
                </dl>
                {/* Why the estimated amount is what it is - the expense-head
                    breakdown the requester entered on submission, previously
                    captured but never shown to the approver (only the single
                    total was visible). */}
                {approval.request.expected_expenses && Object.values(approval.request.expected_expenses).some((amount) => Number(amount) > 0) ? (
                  <dl className="dx-approval-facts">
                    {Object.entries(approval.request.expected_expenses)
                      .filter(([, amount]) => Number(amount) > 0)
                      .map(([key, amount]) => (
                        <div key={key}>
                          <dt>{EXPECTED_EXPENSE_KEYS.find((entry) => entry.key === key)?.label ?? "Expense head"}</dt>
                          <dd>{money(amount)}</dd>
                        </div>
                      ))}
                    <div><dt>Estimated total</dt><dd>{money(sumExpectedExpenses(approval.request.expected_expenses))}</dd></div>
                  </dl>
                ) : null}
                <ApprovalJourneyCell journey={approval.journey} submittedAt={approval.request.created_at} submittedBy={approval.request.requesterName} currentStep={statusLabel(approval.assignee_role)} />
                <ApprovalNote id={`pre:${approval.request.id}`} notes={notes} onChange={(value) => setNote(`pre:${approval.request.id}`, value)} placeholder="Required when rejecting" />
                <ApprovalToolbar
                  onApprove={() => void act(() => decidePreRequest(approval.request.id, "approved"))}
                  onReject={() => void act(() => decidePreRequest(approval.request.id, "rejected"))}
                  saving={saving}
                  showReturn={false}
                />
              </ApprovalModal>
            );
          })()}
          {(() => {
            const id = activeKey?.match(/^reimbursement-claim:(.+)$/)?.[1];
            const approval = id ? reimbursements.find((entry) => entry.claim.id === id) : undefined;
            if (!approval) return null;
            const financeReview = approval.stage_code === "finance" || approval.step_name === "Finance approval";
            const items = approval.claim.hr_expense_items ?? [];
            const payableTotal = items.reduce((sum, item) => sum + expensePayable(item), 0);
            const adjustedCount = items.filter((item) => item.finance_policy_snapshot?.finance_adjustment).length;
            const cappedCount = items.filter((item) => item.finance_policy_snapshot?.excess_action === "cap" && Number(item.finance_policy_snapshot.excess_amount) > 0).length;
            const exceptionCount = items.filter((item) => item.finance_policy_snapshot?.excess_action === "special_approval" && Number(item.finance_policy_snapshot.excess_amount) > 0).length;
            return (
              <ApprovalModal onClose={closeModal} title={approval.claim.requesterName} wide>
                <ApprovalHead
                  badge={<span className="dx-approval-badge">{money(approval.claim.total_claimed)}</span>}
                  eyebrow={`${approval.claim.claim_no} · Claim · ${approval.step_name}`}
                  meta={[approval.claim.requesterCode || null, approval.claim.purpose].filter(Boolean).join(" · ")}
                  name={approval.claim.requesterName}
                />
                <ExpenseClaimSummary
                  purpose={approval.claim.purpose}
                  requesterCode={approval.claim.requesterCode}
                  requestNote={approval.claim.requestNote}
                  totalClaimed={approval.claim.total_claimed}
                  tripFrom={approval.claim.trip_from}
                  tripTo={approval.claim.trip_to}
                  visitStations={approval.claim.visitStations}
                />
                <ExpenseClaimLines items={items} attachments={approval.claim.attachments} />
                {financeReview ? <section className="dx-finance-review">
                  <header>
                    <span><small>Claimed</small><strong>{money(approval.claim.total_claimed)}</strong></span>
                    <span className={adjustedCount ? "warning" : ""}><small>{adjustedCount ? "Payable · Finance adjusted" : "Policy payable"}</small><strong>{money(payableTotal)}</strong></span>
                    <span className={cappedCount ? "warning" : ""}><small>Capped lines</small><strong>{cappedCount}</strong></span>
                    <span className={exceptionCount ? "danger" : ""}><small>Exceptions</small><strong>{exceptionCount}</strong></span>
                  </header>
                  <div className="dx-finance-review-table" role="table" aria-label="Finance policy review by expense head">
                    <div className="head" role="row"><span>Expense head</span><span>Claimed</span><span>Policy rule</span><span>Payable</span><span>Assessment</span></div>
                    {items.map((item) => {
                      const quote = item.finance_policy_snapshot;
                      const state = expensePolicyState(quote);
                      const adjustment = quote?.finance_adjustment;
                      const editing = payableEdit?.itemId === item.id ? payableEdit : null;
                      return <div className={editing ? "row editing" : "row"} key={item.id} role="row">
                        <span><b>{expenseCategoryName(item)}</b><small>{displayDate(item.expense_date)}{Number(quote?.days) > 1 ? ` · ${quote?.days} days / nights` : ""}{item.merchant ? ` · ${item.merchant}` : ""}</small>{item.description ? <small>{item.description}</small> : null}</span>
                        <span data-label="Claimed">{money(item.amount)}</span>
                        <span data-label="Policy rule">{expensePolicyRule(quote)}</span>
                        <span data-label="Payable">
                          <b>{money(expensePayable(item))}</b>
                          {adjustment ? <small>Policy {money(adjustment.policy_eligible_amount)}</small> : null}
                          {editing ? null : <button className="dx-finance-payable-edit" disabled={saving} onClick={() => { setError(""); setPayableEdit({ itemId: item.id, amount: String(expensePayable(item)), note: "" }); }} type="button"><Pencil />Edit</button>}
                        </span>
                        <span data-label="Assessment"><em className={state.tone}>{state.label}</em>{adjustment ? <small title={adjustment.note}>{adjustment.note}</small> : quote?.policy_note ? <small title={quote.policy_note}>{quote.policy_note}</small> : null}</span>
                        {editing ? <form className="dx-finance-payable-form" onSubmit={(event) => { event.preventDefault(); void adjustReimbursementItem(approval.claim.id, item); }}>
                          <label>Payable amount (₹)<input autoFocus inputMode="decimal" max={Number(item.amount)} min="0" onChange={(event) => setPayableEdit({ ...editing, amount: event.target.value })} required step="0.01" type="number" value={editing.amount} /><small>Up to the claimed {money(item.amount)}</small></label>
                          <label>Reason<input maxLength={500} minLength={3} onChange={(event) => setPayableEdit({ ...editing, note: event.target.value })} placeholder="e.g. 3 nights at ₹1,200; special approval mail verified" required value={editing.note} /></label>
                          {error ? <p className="dx-approval-error" role="alert">{error}</p> : null}
                          <div><button disabled={saving} onClick={() => { setError(""); setPayableEdit(null); }} type="button">Cancel</button><button className="primary" disabled={saving} type="submit">{saving ? "Saving…" : "Save payable"}</button></div>
                        </form> : null}
                      </div>;
                    })}
                  </div>
                  <p>Finance must verify the receipt, expense head, business-policy limit, eligible payable amount, and exception status before deciding. Use Edit to set a line's payable amount after checking a special approval; the amount sent to Payments is the payable total shown above.</p>
                </section> : null}
                <ApprovalJourneyCell journey={approval.journey} submittedAt={approval.claim.submitted_at} submittedBy={approval.claim.requesterName} currentStep={approval.step_name} />
                <PreviousReturnCell previousReturn={approval.previousReturn} />
                <ApprovalNote id={approval.claim.id} notes={notes} onChange={(value) => setNote(approval.claim.id, value)} placeholder={financeReview && exceptionCount ? "Required: record the policy-exception decision" : approval.step_name.includes("Policy excess") ? "Required: reason for approving this excess" : "Required when returning or rejecting"} />
                <ApprovalToolbar
                  onApprove={() => void act(() => decideReimbursement(approval.claim.id, "approved"))}
                  onReject={() => void act(() => decideReimbursement(approval.claim.id, "rejected"))}
                  onReturn={() => void act(() => decideReimbursement(approval.claim.id, "returned"))}
                  saving={saving}
                />
              </ApprovalModal>
            );
          })()}
          {(() => {
            const claimId = activeKey?.match(/^reimbursement-oversight:(.+)$/)?.[1];
            const claim = claimId && expenseOversightDetail?.id === claimId ? expenseOversightDetail : null;
            if (!claim) return null;
            return <ApprovalModal onClose={closeModal} title={claim.requesterName} wide>
              <ApprovalHead
                badge={<span className="dx-approval-badge">{money(claim.total_approved ?? claim.total_claimed)}</span>}
                eyebrow={`${claim.claim_no} · Read-only visibility`}
                meta={`${claim.requesterCode || "—"} · ${claim.purpose}`}
                name={claim.requesterName}
              />
              <div className="dx-oversight-status"><span><small>Status</small><strong>{statusLabel(claim.status)}</strong></span><span><small>Submitted</small><strong>{dateTime(claim.submitted_at ?? null)}</strong></span><span><small>Claimed</small><strong>{money(claim.total_claimed)}</strong></span><span><small>Approved / payable</small><strong>{claim.total_approved == null ? "Pending" : money(claim.total_approved)}</strong></span></div>
              <ExpenseClaimSummary
                purpose={claim.purpose}
                requesterCode={claim.requesterCode}
                requestNote={claim.requestNote}
                totalApproved={claim.total_approved}
                totalClaimed={claim.total_claimed}
                tripFrom={claim.trip_from}
                tripTo={claim.trip_to}
                visitStations={claim.visitStations}
              />
              <ExpenseClaimLines items={claim.items} attachments={claim.attachments} />
              <section className="dx-oversight-route">
                <h3>Approval route</h3>
                {claim.steps.map((step) => <div key={step.id}><i className={`status-${step.status}`}>{step.status === "approved" ? <Check /> : <Clock3 />}</i><span><strong>{step.approver_name} · {step.step_name}</strong><small>{statusLabel(step.status)}{step.decided_at ? ` · ${dateTime(step.decided_at)}` : ""}{step.decision_note ? ` · ${step.decision_note}` : ""}</small></span></div>)}
              </section>
              <p className="dx-approval-inline-note">Visibility does not make you an approver. Actions remain available only to the person assigned to the current step.</p>
            </ApprovalModal>;
          })()}
        </div>
      ) : null}

      {!loading && section === "exits" ? (
        <div className="dx-approval-list">
          {exitWithdrawalApprovals.map((approval) => (
            <ApprovalRow
              badge={<span className="dx-approval-badge">Withdraw</span>}
              eyebrow={`${approval.caseNumber} · Withdrawal review`}
              key={`exit-withdraw:${approval.caseId}`}
              meta={`${approval.requesterCode || "—"} · ${profileLabel(approval.profileType)}`}
              name={personWithLocation(approval.requesterName, approval.stationName, approval.stationCode)}
              approveLabel="Accept withdrawal"
              onReview={() => setActiveKey(`exit-withdraw:${approval.caseId}`)}
              saving={saving}
            />
          ))}
          {exitApprovals.map((approval) => (
            <ApprovalRow
              badge={<span className="dx-approval-badge">Step {approval.stepOrder}</span>}
              eyebrow={`${approval.caseNumber} · ${approval.stepName}`}
              key={approval.id}
              meta={`${approval.requesterCode || "—"} · ${profileLabel(approval.profileType)}`}
              name={personWithLocation(approval.requesterName, approval.stationName, approval.stationCode)}
              onReview={() => setActiveKey(`exit:${approval.id}`)}
              saving={saving}
            />
          ))}
          {!exitApprovals.length && !exitWithdrawalApprovals.length ? (
            <div className="dx-empty"><DoorOpen /><strong>No exit approvals</strong><small>Exit and withdrawal steps assigned to you will appear here.</small></div>
          ) : null}
          {(() => {
            const caseId = activeKey?.match(/^exit-withdraw:(.+)$/)?.[1];
            const approval = caseId ? exitWithdrawalApprovals.find((entry) => entry.caseId === caseId) : undefined;
            if (!approval) return null;
            const personName = personWithLocation(approval.requesterName, approval.stationName, approval.stationCode);
            return (
              <ApprovalModal onClose={closeModal} title={personName}>
                <ApprovalHead
                  badge={<span className="dx-approval-badge">Withdraw</span>}
                  eyebrow={`${approval.caseNumber} · Withdrawal review`}
                  meta={`${approval.requesterCode || "—"} · ${profileLabel(approval.profileType)}`}
                  name={personName}
                />
                <dl className="dx-approval-facts">
                  <div><dt>Last working day</dt><dd>{displayDate(approval.requestedLastWorkingDate)}</dd></div>
                  <div><dt>Exit reason</dt><dd>{approval.reason}</dd></div>
                  <div><dt>Requested</dt><dd>{dateTime(approval.requestedAt)}</dd></div>
                </dl>
                <ApprovalJourneyCell journey={approval.journey} submittedAt={approval.requestedAt} submittedBy={approval.requesterName} currentStep="Withdrawal review" />
                <ApprovalNote id={`exit-withdraw:${approval.caseId}`} notes={notes} onChange={(value) => setNote(`exit-withdraw:${approval.caseId}`, value)} placeholder="Required when keeping the exit open" />
                <ApprovalToolbar
                  approveLabel="Accept withdrawal"
                  onApprove={() => void act(() => decideExitWithdrawal(approval.caseId, "approved"))}
                  onReject={() => void act(() => decideExitWithdrawal(approval.caseId, "rejected"))}
                  rejectLabel="Keep exit open"
                  saving={saving}
                  showReturn={false}
                />
              </ApprovalModal>
            );
          })()}
          {(() => {
            const id = activeKey?.match(/^exit:(.+)$/)?.[1];
            const approval = id ? exitApprovals.find((entry) => entry.id === id) : undefined;
            if (!approval) return null;
            const personName = personWithLocation(approval.requesterName, approval.stationName, approval.stationCode);
            return (
              <ApprovalModal onClose={closeModal} title={personName}>
                <ApprovalHead
                  badge={<span className="dx-approval-badge">Step {approval.stepOrder}</span>}
                  eyebrow={`${approval.caseNumber} · ${approval.stepName}`}
                  meta={`${approval.requesterCode || "—"} · ${profileLabel(approval.profileType)}`}
                  name={personName}
                />
                <dl className="dx-approval-facts">
                  <div><dt>Last working day</dt><dd>{displayDate(approval.requestedLastWorkingDate)}</dd></div>
                  <div><dt>Reason</dt><dd>{approval.reason}</dd></div>
                  <div><dt>Submitted</dt><dd>{dateTime(approval.submittedAt)}</dd></div>
                </dl>
                <ApprovalJourneyCell journey={approval.journey} submittedAt={approval.submittedAt} submittedBy={approval.requesterName} currentStep={approval.stepName} />
                <ApprovalNote id={`exit:${approval.id}`} notes={notes} onChange={(value) => setNote(`exit:${approval.id}`, value)} placeholder="Required when rejecting" />
                <ApprovalToolbar
                  onApprove={() => void act(() => decideExit(approval.id, "approved"))}
                  onReject={() => void act(() => decideExit(approval.id, "rejected"))}
                  saving={saving}
                  showReturn={false}
                />
              </ApprovalModal>
            );
          })()}
        </div>
      ) : null}

      <p className="dx-approval-footnote"><ClipboardCheck /> Only requests you are authorised to review appear here. Open a request to see the details and approval history.</p>
    </section>
  );
}

type ReimbursementHistoryItem = ReimbursementApproval & {
  status: string;
  decision_note?: string | null;
  decided_at?: string | null;
  claim: ReimbursementApproval["claim"] & { status?: string; total_approved?: number | null; trip_from?: string | null; trip_to?: string | null };
};

/**
 * The approver's own decided reimbursement claims: closed by default, loaded
 * when opened, 10 per page, and each claim expands to its full details.
 */
function ReimbursementApprovalHistory({ account }: { account: AppAccount }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: ReimbursementHistoryItem[]; total: number; pageSize: number } | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState("");

  const loadPage = useCallback(async (nextPage: number) => {
    setLoadingHistory(true);
    setHistoryError("");
    try {
      const query = new URLSearchParams({ accountId: account.id, profileType: account.profileType, kind: "approval_history", page: String(nextPage) });
      const response = await fetch(`/api/connect/reimbursements?${query}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to load your approval history.");
      setData(payload.history);
      setPage(nextPage);
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "Unable to load your approval history.");
    } finally {
      setLoadingHistory(false);
    }
  }, [account.id, account.profileType]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const decidedOn = (value?: string | null) => value ? new Date(value).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—";

  return (
    <details className="dx-approval-history" open={open} onToggle={(event) => {
      const isOpen = (event.currentTarget as HTMLDetailsElement).open;
      setOpen(isOpen);
      if (isOpen && !data && !loadingHistory) void loadPage(1);
    }}>
      <summary><span><strong>My approval history</strong><small>Claims you have approved, returned or rejected</small></span>{data ? <em>{data.total}</em> : null}</summary>
      {open ? <div className="dx-approval-history-body">
        {historyError ? <p className="dx-approval-error">{historyError}</p> : null}
        {loadingHistory && !data ? <p className="dx-approval-history-empty">Loading…</p> : null}
        {data && !data.items.length ? <p className="dx-approval-history-empty">No reimbursement claims decided by you yet.</p> : null}
        {data?.items.map((item) => {
          const lines = item.claim.hr_expense_items ?? [];
          return <details className="dx-approval-history-item" key={item.id}>
            <summary>
              <span><strong>{item.claim.requesterName}</strong><small>{item.claim.claim_no} · {item.step_name} · {decidedOn(item.decided_at)}</small></span>
              <span className="dx-approval-history-side"><b>{money(item.claim.total_claimed)}</b><i className={`dx-request-status ${item.status}`}>{statusLabel(item.status)}</i></span>
            </summary>
            <dl className="dx-approval-facts">
              <div><dt>Claimant</dt><dd>{item.claim.requesterName}{item.claim.requesterCode ? ` · ${item.claim.requesterCode}` : ""}</dd></div>
              <div><dt>Purpose</dt><dd>{item.claim.purpose}</dd></div>
              {item.claim.trip_from || item.claim.trip_to ? <div><dt>Trip</dt><dd>{item.claim.trip_from ? displayDate(item.claim.trip_from) : "—"} – {item.claim.trip_to ? displayDate(item.claim.trip_to) : "—"}</dd></div> : null}
              <div><dt>Claimed</dt><dd>{money(item.claim.total_claimed)}{item.claim.total_approved != null ? ` · approved ${money(item.claim.total_approved)}` : ""}</dd></div>
              <div><dt>Claim status now</dt><dd>{statusLabel(item.claim.status ?? "")}</dd></div>
              <div><dt>Your decision</dt><dd>{statusLabel(item.status)} on {decidedOn(item.decided_at)}{item.decision_note ? ` · ${item.decision_note}` : ""}</dd></div>
            </dl>
            <ExpenseClaimLines items={lines} attachments={item.claim.attachments} />
            <ApprovalJourneyCell journey={item.journey} submittedAt={item.claim.submitted_at} submittedBy={item.claim.requesterName} currentStep={item.step_name} />
          </details>;
        })}
        {data && pages > 1 ? <nav className="dx-approval-history-pages" aria-label="Approval history pages">
          <button disabled={page <= 1 || loadingHistory} onClick={() => void loadPage(page - 1)} type="button">Previous</button>
          <span>Page {page} of {pages}</span>
          <button disabled={page >= pages || loadingHistory} onClick={() => void loadPage(page + 1)} type="button">Next</button>
        </nav> : null}
      </div> : null}
    </details>
  );
}
