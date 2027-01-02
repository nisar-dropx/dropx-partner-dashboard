"use client";
import { PaymentReadiness } from "./workforce-payment-readiness";
import type { ReadinessOptions } from "@/lib/workforce-payment-readiness";
import { facetRows } from "@/lib/dependent-filters";
import { validPayoutPublicationPeriod, validPayoutSelectionPeriod, payoutPublicationPeriodLabel } from "@/lib/payout-publication-period";
import { ReportTable } from "@/components/report-table";
import { PayoutCountDetails } from "@/components/payout-count-details";
import { PayoutAttendanceDetails } from "@/components/payout-attendance-details";
import { ExtendPayoutDisputeWindow } from "@/components/extend-payout-dispute-window";
import { DEFAULT_PAYOUT_DISPUTE_HOURS, MAX_PAYOUT_DISPUTE_HOURS, PAYOUT_DISPUTE_HOUR_PRESETS, payoutDisputeHours } from "@/lib/payout-dispute-window";


import { groupWorkforceDeductionDisplay } from "@/lib/workforce-loss-recovery";
import type { WorkforceDeductionDetail } from "@/lib/workforce-deductions";
import { isKilometreField, routePendingLabel, type DailyRouteFuel } from "@/lib/workforce-route-distance";
import { ChevronDown, Search } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { useWorkforcePaymentStatus } from "@/components/use-workforce-payment-status";
import { useRouter } from "next/navigation";
import { buildWorkforcePayoutCsv } from "@/lib/workforce-payout-export";
import {
  WORKFORCE_PAYOUT_FILTER_NONE,
  matchesWorkforcePayoutFilters,
  toggleWorkforcePayoutFilterOption,
  workforcePayoutFacetValues,
  workforcePayoutPaymentStatus,
  workforcePayoutHoldStatus,
  workforcePayoutReadiness
} from "@/lib/workforce-payout-filters";
import {
  buildWorkforcePayoutBankSelectionIndex,
  buildWorkforcePayoutPreliminaryBalanceIndex,
  chunkPayoutRowsBySubject,
  duplicateAdvanceWorkforceIds,
  resolveWorkforcePayoutBankSelection,
  workforcePayoutMappingLockSelectionIds,
  selectedWorkforcePayoutMappingUnlocks,
  type WorkforcePayoutPublicationLockState
} from "@/lib/workforce-payout-action-selection";
import { chunkedValues } from "@/lib/bounded-concurrency";
import { WORKFORCE_PAYOUT_INPUTS_CHANGED_EVENT } from "@/lib/workforce-payout-client-events";
import { isWorkforcePayoutDisplayPublishable } from "@/lib/workforce-payout-publication-eligibility";
import { MAX_WORKFORCE_PAYOUT_NOTIFICATION_SELECTION } from "@/lib/workforce-payout-publication-limits";
import { buildWorkforcePayoutPublicationSnapshot } from "@/lib/workforce-payout-publication-snapshot";
import { buildHelperPayoutPublicationSnapshot } from "@/lib/helper-payout-publication-snapshot";
import { PaymentAllocationHistoryButton } from "@/components/payment-allocation-history-button";
import {
  WorkforcePayoutBankDialog,
  type WorkforcePayoutBankOption
} from "@/components/workforce-payout-bank-dialog";
import { WorkforcePayoutBankRedownloadButton } from "@/components/workforce-payout-bank-redownload-button";
import { WorkforcePayoutManualEditor } from "@/components/workforce-payout-manual-editor";
import { WorkforcePayoutBulkCancellation } from "@/components/workforce-payout-bulk-cancellation";
import {
  WorkforcePayoutBulkHold,
  type WorkforcePayoutHoldSelection
} from "@/components/workforce-payout-bulk-hold";
import { WorkforcePayoutPaymentHistoryButton } from "@/components/workforce-payout-payment-history-button";
import type { PaymentAllocationHistoryEntry } from "@/lib/payment-allocation-history";
import {
  workforcePayoutRowSourceIdentities,
  workforcePayoutSourceIdentityKey,
  type WorkforcePayoutSourceIdentity
} from "@/lib/workforce-payout-source-hold";
import {
  isWorkforcePayoutPaymentBalanceAvailable,
  workforcePayoutPaymentEligibilityLabel,
  type WorkforcePayoutPaymentSummary
} from "@/lib/workforce-payout-payment-summary";

export type WorkforcePayoutLine = {
  code: string;
  label: string;
  componentType: "production" | "amount";
  count: number;
  rate: number;
  amount: number;
  schedule?: "per_unit" | "per_day" | "per_hour" | "per_month";
  sortOrder?: number;
  reportedCount?: number;
  thresholdDeducted?: number;
  thresholdPeriod?: "day" | "month" | null;
  thresholdMinimum?: number | null;
  thresholdConfigurationMissing?: boolean;
  inclusionBaseCount?: number;
};

export type WorkforcePayoutAttendanceRange = {
  basis: "hours" | "days";
  quantity: number;
  effectiveFrom: string;
  effectiveTo: string;
};

export type WorkforcePayoutRow = {
  crossStationPay?: import("@/lib/worked-id-cross-pay").WorkedIdCrossPay;
  readinessDates?: string[];
  reportUnits?: number;
  whatsappPublicationId?: string | null; whatsappStatus?: "Sent" | "Skipped" | null; whatsappCanResend?: boolean;
  id: string; dropxId: string; dropxStatus: string; name: string; designation: string; designationCode?: string; providerMemberId: string; providerMemberName: string; locationId: string | null;
  reviewSubjectType?: "workforce" | "helper"; reviewSubjectId?: string | null; reviewToken?: string | null; publicationDependencyHash?: string | null;
  publicationCalculationStatus?: string;
  publicationLocations?: Array<{ id: string; label: string }>;
  publicationLockState?: WorkforcePayoutPublicationLockState | null;
  publicationPaymentReady?: boolean;
  publicationTargetAmount?: number | null;
  location: string; provider: string; model: string; paymentMethod: string; mappingStatus: string; paymentDetailsAvailable: boolean; workDays: number; workDaysSource: string; production: number;
  paymentMethodBreakdown: Array<{ id: string; label: string; amount: number }>;
  history: PaymentAllocationHistoryEntry[];
  productionBreakdown: WorkforcePayoutLine[];
  dailyBreakdown: Array<{
    date: string;
    workDayUnits: number;
    attendanceSource: string;
    exclusion?: {
      reason: string;
      reference?: string;
      paymentStatus?: string;
      production: Array<{ code: string; count: number | null; rate: number }>;
    };
    deliveryReview?: { deliveries: number; threshold: number };
    cpsShipments?: number;
    routeFuel?: DailyRouteFuel;
    methodAmounts: Array<{ id: string; label: string; amount: number }>;
    baseAmount: number;
    lines: WorkforcePayoutLine[];
    attendanceRange?: WorkforcePayoutAttendanceRange;
  }>;
  additionalPaymentBreakdown?: Array<{
    fieldId: string;
    code: string;
    label: string;
    calculationType: "manual_amount" | "units_x_rate";
    inputValue: number;
    rateValue: number | null;
    amount: number;
  }>;
  incentiveAmount?: number;
  incentiveBreakdown?: Array<{
    planId: string;
    code: string;
    label: string;
    amount: number;
    cycles: Array<{
      cycleKey: string;
      cycleLabel: string;
      metricValue: number;
      numerator: number | null;
      denominator: number | null;
      presentDays?: number;
      lateDays?: number;
      minimumPresentDays?: number;
      allowedLateDays?: number;
      reportingTime?: string;
      attendanceRequired?: boolean;
      reportingTimeRequired?: boolean;
      attendanceThresholdType?: "minimum_days" | "maximum_absent_days";
      maximumAbsentDays?: number;
      expectedDays?: number;
      reportingDays?: number;
      shipmentCount?: number;
      rewardType?: "flat" | "per_shipment";
      amount: number;
      status: "earned" | "in_progress" | "below_minimum" | "not_qualified";
    }>;
  }>;
  paymentSummary?: WorkforcePayoutPaymentSummary;
  paymentSourceIdentity?: WorkforcePayoutSourceIdentity;
  paymentSourceIdentities?: WorkforcePayoutSourceIdentity[];
  baseAmount: number; additions: number; grossPayment: number; deductions: number; deductionBreakdown: Array<{ code: string; label: string; amount: number; recoveryKey?: string; details?: WorkforceDeductionDetail[] }>; panAadhaarStatus: "LINKED" | "NOT LINKED" | ""; netAmount: number; status: string;
};

export type WorkforcePayoutMappingUnlock = {
  impactedWorkforceIds?: readonly string[];
  id: string;
  workforceId: string;
  dropxId: string;
  name: string;
  reason: string;
  unlockedAt: string;
};

function money(value: number) { return `Rs ${value.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`; }
function exactMoney(value: number) { return `Rs ${value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; }
function rateMoney(value: number) { return `Rs ${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`; }
function routeKm(value: number) { return value.toLocaleString("en-IN", { maximumFractionDigits: 4 }); }
function units(value: number) { return value.toLocaleString("en-IN", { maximumFractionDigits: 2 }); }
function dateLabel(value: string) { return value.split("-").reverse().join("/"); }
function workDaysValue(value: number, source: string) { return source.toLowerCase().includes("unavailable") ? "" : value; }
function workDaysDisplay(value: number, source: string) { return workDaysValue(value, source) === "" ? "—" : units(value); }
function manualAttendancePeriod(row: WorkforcePayoutRow, periodStart: string, periodEnd: string) {
  const paymentMethodIds = new Set(row.paymentMethodBreakdown.map((method) => method.id));
  const applicableAllocations = row.history.filter((entry) =>
    paymentMethodIds.has(entry.paymentMethodId)
    && entry.locationLabel === row.location
    && entry.effectiveFrom <= periodEnd
    && (!entry.effectiveTo || entry.effectiveTo >= periodStart)
  );
  if (applicableAllocations.length !== 1) return {};
  const allocation = applicableAllocations[0];
  const allocationFrom = allocation.effectiveFrom > periodStart ? allocation.effectiveFrom : periodStart;
  const allocationTo = allocation.effectiveTo && allocation.effectiveTo < periodEnd ? allocation.effectiveTo : periodEnd;
  const activeDates = row.dailyBreakdown
    .map((day) => day.date)
    .filter((date) => date >= allocationFrom && date <= allocationTo)
    .sort();
  const attendanceFrom = activeDates[0] ?? allocationFrom;
  const attendanceTo = activeDates.at(-1) ?? allocationTo;
  return attendanceFrom <= attendanceTo ? { attendanceFrom, attendanceTo } : {};
}
const PAYOUT_ACTION_REQUEST_CHUNK_SIZE = 50;
const ADVANCE_ACTION_REQUEST_CHUNK_SIZE = 1000;
const ADVANCE_DEDUCTION_LOCKED_STATUSES = new Set(["approved", "paid", "finalized", "finalised"]);
function canSendPayoutForReview(row: WorkforcePayoutRow, audience: "workforce" | "helpers") {
  if (row.paymentSummary?.status === "Payment Processing") return false;
  return Boolean(row.reviewSubjectId && row.locationId && row.reviewToken && row.paymentDetailsAvailable)
    && isWorkforcePayoutDisplayPublishable(row.status);
}
function canDeductAdvanceFromPayout(row: WorkforcePayoutRow) {
  return Boolean(row.reviewSubjectId && row.locationId && row.paymentDetailsAvailable)
    && row.paymentSummary?.status !== "Payment Processing"
    && row.publicationLockState !== "unlocked"
    && !ADVANCE_DEDUCTION_LOCKED_STATUSES.has(row.status.trim().toLowerCase());
}
function canManuallyEditPayout(row: WorkforcePayoutRow) {
  return Boolean(row.reviewSubjectId && row.locationId && row.dropxId)
    && row.mappingStatus !== "Payment setup conflict"
    && row.paymentSummary?.status !== "Payment Processing";
}
function publicationRefreshPending(row: WorkforcePayoutRow) {
  return row.paymentSummary?.eligible === false
    && row.paymentSummary.eligibilityCode?.trim().toLowerCase() === "publication_refresh_pending";
}
function hasActiveWorkforceProfileStatus(row: WorkforcePayoutRow) {
  return row.dropxStatus.trim().toLowerCase() === "active";
}
function normalizedPayoutStatus(status: unknown) {
  return String(status ?? "").trim().toLowerCase();
}
function isPayoutOnHoldStatus(status: unknown) {
  const normalized = normalizedPayoutStatus(status);
  return normalized === "on hold" || normalized === "payment on hold";
}
function payoutDisplayStatus(status: string) {
  return isPayoutOnHoldStatus(status) ? "On Hold" : status;
}
function isPayoutProcessing(row: WorkforcePayoutRow) {
  return normalizedPayoutStatus(row.paymentSummary?.status ?? row.status) === "payment processing";
}
function canChangePayoutHold(row: WorkforcePayoutRow) {
  return Boolean(row.reviewSubjectId || workforcePayoutRowSourceIdentities(row).length)
    && row.mappingStatus !== "Payment setup conflict"
    && !isPayoutProcessing(row);
}

function payoutHoldSelectionTarget(
  row: WorkforcePayoutRow,
  audience: "workforce" | "helpers",
  hasAllLocationAccess: boolean
): WorkforcePayoutHoldSelection | null {
  const workforceId = String(row.reviewSubjectId ?? "").trim().toLowerCase();
  const sourceTargets = audience === "workforce" ? workforcePayoutRowSourceIdentities(row) : [];
  // A provider payout row is a location/source target even for company admins.
  if (audience === "workforce" && sourceTargets.length) {
    return {workforceId:undefined,sourceTargets,dropxId:row.dropxId,name:row.name};
  }
  if (!hasAllLocationAccess) {
    return audience === "workforce" && sourceTargets.length
      ? { workforceId: undefined, sourceTargets, dropxId: row.dropxId, name: row.name }
      : null;
  }
  if (!workforceId && !sourceTargets.length) return null;
  return {
    workforceId: workforceId || undefined,
    sourceTargets,
    dropxId: row.dropxId,
    name: row.name
  };
}
function isPayoutOnHold(row: WorkforcePayoutRow) {
  return isPayoutOnHoldStatus(row.paymentSummary?.status ?? row.status)
    || normalizedPayoutStatus(row.paymentSummary?.eligibilityCode) === "payment_on_hold";
}
function canCreateBankPayment(
  row: WorkforcePayoutRow,
  audience: "workforce" | "helpers",
  preliminaryAvailableToPay = 0
) {
  const visibleStatus = String(row.paymentSummary?.status ?? row.status).trim().toLowerCase();
  const hasAuthoritativeCandidate = row.publicationPaymentReady === true
    && row.paymentSummary?.eligible === true
    && Number(row.paymentSummary?.availableToPay ?? 0) > 0;
  const canRefreshCandidate = audience === "workforce"
    && publicationRefreshPending(row)
    && preliminaryAvailableToPay > 0;
  const paymentStatusBlocked = visibleStatus === "payment processing"
    || visibleStatus === "payment on hold"
    || isPayoutOnHoldStatus(visibleStatus)
    || (audience === "workforce" && visibleStatus === "pan not linked");
  return Boolean(row.reviewSubjectId && (audience === "helpers" || row.paymentDetailsAvailable))
    && (audience === "helpers" || hasActiveWorkforceProfileStatus(row))
    && (audience === "helpers" || row.publicationLockState === "locked")
    && row.paymentSummary?.status !== "Payment Processing"
    && !paymentStatusBlocked
    && (audience === "helpers" || row.panAadhaarStatus !== "NOT LINKED")
    && (hasAuthoritativeCandidate || canRefreshCandidate);
}
function canCancelProcessingPayment(row: WorkforcePayoutRow) {
  return row.paymentSummary?.status === "Payment Processing"
    && Number(row.paymentSummary.processingInstructionAmount ?? 0) > 0
    && Boolean(row.paymentSummary.processingPaymentItemId);
}
function missingPayoutNotificationLocations(
  allRows: WorkforcePayoutRow[],
  selectedRows: WorkforcePayoutRow[],
  audience: "workforce" | "helpers"
) {
  const selectedLocations = new Set(selectedRows.map((row) => `${String(row.reviewSubjectId ?? "")}|${String(row.locationId ?? "")}`));
  const missingBySubject = new Map<string, { dropxId: string; name: string; locations: Set<string> }>();
  const selectedBySubject = new Map<string, WorkforcePayoutRow>();
  selectedRows.forEach((row) => {
    const subjectId = String(row.reviewSubjectId ?? "");
    if (subjectId && !selectedBySubject.has(subjectId)) selectedBySubject.set(subjectId, row);
  });
  selectedBySubject.forEach((selectedRow, subjectId) => {
    const requiredLocations = selectedRow.publicationLocations?.length
      ? selectedRow.publicationLocations
      : allRows.flatMap((row) => row.reviewSubjectId === subjectId && canSendPayoutForReview(row, audience) && row.locationId
        ? [{ id: row.locationId, label: row.location || "Unassigned location" }]
        : []);
    requiredLocations.forEach((location) => {
      if (selectedLocations.has(`${subjectId}|${location.id}`)) return;
      const current = missingBySubject.get(subjectId) ?? {
        dropxId: selectedRow.dropxId || subjectId,
        name: selectedRow.name,
        locations: new Set<string>()
      };
      current.locations.add(location.label || "Unassigned location");
      missingBySubject.set(subjectId, current);
    });
  });
  return [...missingBySubject.values()].map((entry) => ({
    dropxId: entry.dropxId,
    name: entry.name,
    locations: [...entry.locations].sort((left, right) => left.localeCompare(right))
  }));
}
function statusTone(status: string) {
  if (status === "Nill mapped" || status === "Ready for review" || status === "Ready for Payment" || status === "Approved" || status === "Payment published" || status === "Paid") return "good";
  if (status === "Under Review" || status === "Returned" || status === "Notification queued" || status === "Delivery needs review" || status === "Mapping unlocked" || status === "Payment Processing" || status === "On Hold" || status === "Payment On Hold" || status === "PAN Not Linked" || status === "Partially Paid" || status === "Publication refresh pending" || status === "Republish required" || status === "Relock required" || status === "No positive balance") return "warn";
  if (status === "ID not mapped" || status === "Mapping conflict" || status === "Notification failed" || status === "Payment Failed" || status === "Payment Cancelled" || status === "Payment profile unavailable" || status === "Payment unavailable") return "bad";
  if (status === "Configuration incomplete" || status === "Payment method not allocated" || status === "Payment details required" || status === "Current location required") return "warn";
  return "payout-status-neutral";
}

function PayoutMultiFilter({ allLabel, label, onChange, options, selected, disabled=false }: {
  allLabel: string;
  label: string;
  onChange: (values: string[]) => void;
  options: string[];
  selected: string[];
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const implicitAll = selected.length === 0;
  const selectedOptions = useMemo(() => options.filter((option) => selectedSet.has(option)), [options, selectedSet]);
  const visibleOptions = useMemo(() => {
    const term = query.trim().toLowerCase();
    return options.filter((option) => !term || option.toLowerCase().includes(term));
  }, [options, query]);
  const summary = selected.length === 0
    ? allLabel
    : selectedOptions.length === 0
      ? "None selected"
      : selectedOptions.length <= 2
        ? selectedOptions.join(", ")
        : `${selectedOptions.length} selected`;

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    function closeOnOutsideClick(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  function toggle(value: string) {
    onChange(toggleWorkforcePayoutFilterOption(options, selected, value));
  }

  return <div className="payout-multi-filter" ref={rootRef}>
    <span>{label}</span>
    <div className="multi-select">
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${label}: ${summary}`}
        className={`multi-select-trigger ${open ? "open" : ""}`}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <span className="multi-select-summary">{summary}</span>
        <ChevronDown aria-hidden="true" className="multi-select-chevron" size={15} />
      </button>
      {open ? <div aria-label={`${label} options`} className="multi-select-menu payout-filter-menu" role="dialog">
        <div className="multi-select-search payout-filter-search">
          <Search aria-hidden="true" size={14} />
          <input
            aria-label={`Search ${label.toLowerCase()}`}
            autoFocus
            className="field multi-select-search-field"
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`Search ${label.toLowerCase()}`}
            type="search"
            value={query}
          />
        </div>
        <label className="multi-select-all">
          <input
            checked={selected.length === 0}
            onChange={(event) => onChange(event.target.checked ? [] : [WORKFORCE_PAYOUT_FILTER_NONE])}
            type="checkbox"
          />
          <span>{allLabel}</span>
        </label>
        <div aria-label={label} className="multi-select-options" role="group">
          {visibleOptions.map((option) => <label className={`multi-select-option ${implicitAll || selectedSet.has(option) ? "selected" : ""}`} key={option}>
            <input checked={implicitAll || selectedSet.has(option)} onChange={() => toggle(option)} type="checkbox" />
            <span>{option}</span>
          </label>)}
          {!visibleOptions.length ? <p className="payout-filter-empty">No matching options</p> : null}
        </div>
      </div> : null}
    </div>
  </div>;
}

function PayoutActionMenu({ children, label }: { children: ReactNode; label: string }) {
  return <details className="payout-action-menu" name="payout-action-menus">
    <summary className="button secondary">
      <span>{label}</span>
      <ChevronDown aria-hidden="true" size={15} />
    </summary>
    <div className="payout-action-menu-panel">
      {children}
    </div>
  </details>;
}

export function WorkforcePayoutTable({ readiness: readinessOptions, audience = "workforce", banks = [], canDeductAdvances = false, canEdit = false, canManageMappingLocks = false, canProcessPayments = false, canPublishNotifications = false, hasAllLocationAccess = false, initialSearch = "", locations: controlledLocations, mappingUnlocks = [], onLocationsChange, periodEnd, periodStart, rows: sourceRows }: { readiness?: ReadinessOptions; audience?: "workforce" | "helpers"; banks?: WorkforcePayoutBankOption[]; canDeductAdvances?: boolean; canEdit?: boolean; canManageMappingLocks?: boolean; canProcessPayments?: boolean; canPublishNotifications?: boolean; hasAllLocationAccess?: boolean; initialSearch?: string; locations?: string[]; mappingUnlocks?: WorkforcePayoutMappingUnlock[]; onLocationsChange?: (locations: string[]) => void; periodStart: string; periodEnd: string; rows: WorkforcePayoutRow[] }) {
  const router = useRouter();
  const paymentStatus = useWorkforcePaymentStatus(sourceRows, audience, periodStart, periodEnd);
  const [rowOverrides, setRowOverrides] = useState<Map<string, Partial<WorkforcePayoutRow>>>(() => new Map());
  useEffect(() => { setRowOverrides(new Map()); }, [sourceRows]);
  const rows = useMemo(
    () => paymentStatus.rows.map((row) => {
      const override = rowOverrides.get(row.id);
      return override ? { ...row, ...override } : row;
    }),
    [paymentStatus.rows, rowOverrides]
  );
  const subjectLabel = audience === "helpers" ? "Helper" : "Workforce";
  const subjectLabelLower = subjectLabel.toLowerCase();
  const [search, setSearch] = useState(initialSearch);
  const [uncontrolledLocations, setUncontrolledLocations] = useState<string[]>([]);
  const locations = controlledLocations ?? uncontrolledLocations;
  const setLocations = onLocationsChange ?? setUncontrolledLocations;
  const [designations, setDesignations] = useState<string[]>([]);
  const [providers, setProviders] = useState<string[]>([]);
  const [methods, setMethods] = useState<string[]>([]);
  const [mappingStatuses, setMappingStatuses] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [paymentStatuses, setPaymentStatuses] = useState<string[]>([]);
  const [holds, setHolds] = useState<string[]>([]);
  const [readiness, setReadiness] = useState<string[]>([]);
  const [profiles, setProfiles] = useState<string[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [bankFiles, setBankFiles] = useState<string[]>([]);
  const [whatsappStatuses, setWhatsappStatuses] = useState<string[]>([]);
  const [resendDialog,setResendDialog]=useState<{ids:string[];recipients:number;operationId:string}|null>(null);
  const [resendState,setResendState]=useState({busy:false,error:"",notice:""});
  const [extensionBusy, setExtensionBusy] = useState(false);
  const resendDialogRef=useRef<HTMLElement>(null);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState("50");
  const [expandedId, setExpandedId] = useState("");
  const [stickyScrollWidth, setStickyScrollWidth] = useState(0);
  const [stickyScrollFrame, setStickyScrollFrame] = useState({ left: 0, width: 0, visible: false });
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [reviewState, setReviewState] = useState<{ busy: boolean; error: string; notice: string }>({ busy: false, error: "", notice: "" });
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [sendWhatsAppNotification, setSendWhatsAppNotification] = useState(false);
  const [disputeWindowHours, setDisputeWindowHours] = useState(String(DEFAULT_PAYOUT_DISPUTE_HOURS));
  const [advanceState, setAdvanceState] = useState<{ busy: boolean; error: string; notice: string }>({ busy: false, error: "", notice: "" });
  const [mappingState, setMappingState] = useState<{ busy: boolean; error: string; notice: string }>({ busy: false, error: "", notice: "" });
  const [bankBusy, setBankBusy] = useState(false);
  const [redownloadBusy, setRedownloadBusy] = useState(false);
  const [cancellationBusy, setCancellationBusy] = useState(false);
  const [cancellationNotice, setCancellationNotice] = useState("");
  const [holdBusy, setHoldBusy] = useState(false);
  const [individualHoldBusy, setIndividualHoldBusy] = useState(false);
  const [holdNotice, setHoldNotice] = useState("");
  const [mappingDialog, setMappingDialog] = useState<null | {
    action: "unlock" | "relock";
    explanation: string;
    operationId: string;
  }>(null);
  const tableWrapRef = useRef<HTMLDivElement>(null);
  const stickyScrollRef = useRef<HTMLDivElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const publishDialogRef = useRef<HTMLElement>(null);
  const publishDialogTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mappingDialogRef = useRef<HTMLElement>(null);
  const mappingDialogTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mappingDialogOpen = mappingDialog !== null;
  const deferredSearch = useDeferredValue(search);

  useEffect(() => {
    setSearch(initialSearch);
    setPage(1);
  }, [initialSearch]);
  const locationFilterKey = locations.join("\u0001");
  useEffect(() => {
    setPage(1);
  }, [locationFilterKey]);
  const canViewPaymentHistory = validPayoutPublicationPeriod(periodStart, periodEnd);
  const canPublishPeriod = canEdit && validPayoutSelectionPeriod(periodStart, periodEnd);
  const publicationPeriodLabel = payoutPublicationPeriodLabel(periodStart, periodEnd);
  const canPublish = canPublishPeriod && canPublishNotifications;
  const canManuallyEdit = canEdit;
  const canResendWhatsapp = canEdit && canPublishNotifications && canPublishPeriod;
  const canManageLocks = canManageMappingLocks && audience === "workforce";
  const showSelection = canPublish || canDeductAdvances || canManuallyEdit || canManageLocks || canProcessPayments;
  const preliminaryBankBalances = useMemo(
    () => buildWorkforcePayoutPreliminaryBalanceIndex(rows),
    [rows]
  );
  const displayRows = useMemo(() => rows.map((row) => {
    const status = payoutDisplayStatus(row.status);
    const bankEligible = canCreateBankPayment(row, audience, preliminaryBankBalances.get(row.id) ?? 0);
    const bankFileStatus = !row.paymentSummary ? "Not available"
      : bankEligible ? publicationRefreshPending(row) ? "Refresh required" : "Available" : "Blocked";
    return { ...row, status, bankFileStatus };
  }), [rows, audience, preliminaryBankBalances]);
  const facets = useMemo(() => facetRows(displayRows, {
    location: { selected: locations, values: row => workforcePayoutFacetValues(row.location) },
    designation: { selected: designations, values: row => row.designation },
    provider: { selected: providers, values: row => workforcePayoutFacetValues(row.provider) },
    mappingStatus: { selected: mappingStatuses, values: row => row.mappingStatus },
    status: { selected: statuses, values: row => row.status },
    paymentStatus: { selected: paymentStatuses, values: workforcePayoutPaymentStatus },
    hold: { selected: holds, values: workforcePayoutHoldStatus },
    readiness: { selected: readiness, values: workforcePayoutReadiness },
    profile: { selected: profiles, values: row => row.dropxStatus },
    model: { selected: models, values: row => workforcePayoutFacetValues(row.model) },
    bankFile: { selected: bankFiles, values: row => row.bankFileStatus },
    whatsapp: { selected: whatsappStatuses, values: row => row.whatsappStatus ? [row.whatsappStatus] : [] },
    method: { selected: methods, values: row => row.paymentMethodBreakdown.map(item => item.label) }
  }, row => matchesWorkforcePayoutFilters(row, deferredSearch, { locations: [], designations: [], providers: [], methods: [], mappingStatuses: [], statuses: [] })), [displayRows, deferredSearch, locations, designations, providers, methods, mappingStatuses, statuses, paymentStatuses, holds, readiness, profiles, models, bankFiles, whatsappStatuses]);
  const locationOptions = facets.values("location").filter(value => value !== WORKFORCE_PAYOUT_FILTER_NONE);
  const designationOptions = facets.values("designation").filter(value => value !== WORKFORCE_PAYOUT_FILTER_NONE);
  const providerOptions = facets.values("provider").filter(value => value !== WORKFORCE_PAYOUT_FILTER_NONE);
  const mappingStatusOptions = facets.values("mappingStatus").filter(value => value !== WORKFORCE_PAYOUT_FILTER_NONE);
  const statusOptions = facets.values("status").filter(value => value !== WORKFORCE_PAYOUT_FILTER_NONE);
  const methodOptions = facets.values("method").filter(value => value !== WORKFORCE_PAYOUT_FILTER_NONE);
  const filtered = facets.rows;
  const bankActionableIds = useMemo(() => new Set(rows
    .filter((row) => canCreateBankPayment(
      row,
      audience,
      preliminaryBankBalances.get(row.id) ?? 0
    ))
    .map((row) => row.id)), [audience, preliminaryBankBalances, rows]);
  const pageSize = size === "all" ? Math.max(filtered.length, 1) : Number(size);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, pages);
  const visible = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
  const relockableWorkforceIds = useMemo(() => new Set(mappingUnlocks.flatMap((entry) => [entry.workforceId, ...(entry.impactedWorkforceIds ?? [])])), [mappingUnlocks]);
  const selectable = useMemo(() => filtered.filter((row) => (canPublish && canSendPayoutForReview(row, audience))
    || (canResendWhatsapp && row.whatsappCanResend === true)
    || (audience === "workforce" && canPublish && Boolean(row.whatsappPublicationId))
    || (canDeductAdvances && canDeductAdvanceFromPayout(row))
    || (canManuallyEdit && canManuallyEditPayout(row))
    || (canManageLocks && row.paymentSummary?.status !== "Payment Processing"
      && (row.publicationLockState === "locked"
        || (row.publicationLockState === "unlocked" && relockableWorkforceIds.has(row.reviewSubjectId ?? ""))))
    || (canProcessPayments && (bankActionableIds.has(row.id) || canCancelProcessingPayment(row)))
    || (canProcessPayments && canChangePayoutHold(row) && Boolean(payoutHoldSelectionTarget(row, audience, hasAllLocationAccess)))), [audience, bankActionableIds, canDeductAdvances, canManageLocks, canManuallyEdit, canProcessPayments, canPublish, canResendWhatsapp, filtered, hasAllLocationAccess, relockableWorkforceIds]);
  const selectableIds = useMemo(() => new Set(selectable.map((row) => row.id)), [selectable]);
  const selectedRows = useMemo(() => selectable.filter((row) => selected.has(row.id)), [selectable, selected]);
  const resendSelectedRows=selectedRows.filter(row=>row.whatsappPublicationId && row.whatsappCanResend);
  const reviewSelectedRows = useMemo(() => selectedRows.filter((row) => canSendPayoutForReview(row, audience)), [audience, selectedRows]);
  const advanceSelectedRows = useMemo(() => selectedRows.filter(canDeductAdvanceFromPayout), [selectedRows]);
  const manualSelectedRows = useMemo(() => selectedRows.filter(canManuallyEditPayout), [selectedRows]);
  const processingSelectedRows = useMemo(() => selectedRows.filter(canCancelProcessingPayment), [selectedRows]);
  const processingCancellationItems = useMemo(() => processingSelectedRows.map((row) => ({
    paymentItemId: String(row.paymentSummary?.processingPaymentItemId ?? ""),
    dropxId: row.dropxId,
    name: row.name,
    location: row.location,
    amount: Number(row.paymentSummary?.processingInstructionAmount ?? 0)
  })), [processingSelectedRows]);
  const processingPaymentItemIds = useMemo(
    () => processingSelectedRows.flatMap((row) => row.paymentSummary?.processingPaymentItemId
      ? [row.paymentSummary.processingPaymentItemId]
      : []),
    [processingSelectedRows]
  );
  const processingHoldSubjectIds = useMemo(() => new Set(rows.flatMap((row) =>
    isPayoutProcessing(row) && row.reviewSubjectId
      ? [`${String(row.reviewSubjectId).trim().toLowerCase()}|${row.locationId??""}`]
      : []
  )), [rows]);
  const holdSelections = useMemo(() => {
    const targets = new Map<string, {
      workforceId?: string;
      dropxId: string;
      name: string;
      onHold: boolean;
      sourceTargets: Map<string, WorkforcePayoutSourceIdentity>;
    }>();
    if (audience !== "workforce") return { holdItems: [], releaseItems: [] };
    selectedRows.forEach((row) => {
      const profileWorkforceId = String(row.reviewSubjectId ?? "").trim().toLowerCase();
      const holdTarget = payoutHoldSelectionTarget(row, audience, hasAllLocationAccess);
      if (!holdTarget) return;
      const workforceId = holdTarget.workforceId ?? "";
      const rowSourceTargets = holdTarget.sourceTargets;
      if ((!workforceId && !rowSourceTargets.length)
        || (profileWorkforceId && processingHoldSubjectIds.has(`${profileWorkforceId}|${row.locationId??""}`))
        || !canChangePayoutHold(row)) return;
      const targetKey = workforceId
        ? `workforce:${workforceId}`
        : `source:${rowSourceTargets.map(workforcePayoutSourceIdentityKey).sort().join("|")}`;
      const previous = targets.get(targetKey);
      const sourceTargets = new Map(previous?.sourceTargets ?? []);
      rowSourceTargets.forEach((source) => {
        const sourceKey = workforcePayoutSourceIdentityKey(source);
        sourceTargets.set(sourceKey, source);
      });
      targets.set(targetKey, {
        workforceId: workforceId || undefined,
        dropxId: row.dropxId || previous?.dropxId || "",
        name: row.name || previous?.name || "",
        onHold: Boolean(previous?.onHold || isPayoutOnHold(row)),
        sourceTargets
      });
    });
    const uniqueTargets = [...targets.values()].map((target) => ({
      ...target,
      sourceTargets: [...target.sourceTargets.values()]
    }));
    return {
      holdItems: uniqueTargets.filter((target) => !target.onHold),
      releaseItems: uniqueTargets.filter((target) => target.onHold)
    };
  }, [audience, hasAllLocationAccess, processingHoldSubjectIds, selectedRows]);
  const bankSelectionIndex = useMemo(() => buildWorkforcePayoutBankSelectionIndex(
    rows,
    (row) => bankActionableIds.has(row.id),
    (row) => publicationRefreshPending(row)
      ? preliminaryBankBalances.get(row.id) ?? 0
      : Number(row.paymentSummary?.availableToPay ?? 0)
  ), [bankActionableIds, preliminaryBankBalances, rows]);
  const bankSelection = useMemo(() => resolveWorkforcePayoutBankSelection(
    bankSelectionIndex,
    selected
  ), [bankSelectionIndex, selected]);
  const bankPayoutRows = bankSelection.payoutRows;
  const bankTotalAmount = bankSelection.totalAmount;
  const selectedBankEligibleRowCount = selectedRows.filter((row) => bankActionableIds.has(row.id)).length;
  const selectedBankUnavailableCount = selectedRows.length - selectedBankEligibleRowCount;
  const bankRefreshPendingRows = useMemo(() => new Set(rows
    .filter((row) => bankActionableIds.has(row.id) && publicationRefreshPending(row))
    .map((row) => row.id)), [bankActionableIds, rows]);
  const selectedBankRefreshPendingCount = selectedRows
    .filter((row) => bankRefreshPendingRows.has(row.id))
    .length;
  const mappingUnlockWorkforceIds = useMemo(
    () => workforcePayoutMappingLockSelectionIds(selectedRows, "locked"),
    [selectedRows]
  );
  const relockTargets = useMemo(
    () => selectedWorkforcePayoutMappingUnlocks(selectedRows, mappingUnlocks),
    [selectedRows, mappingUnlocks]
  );
  const advanceSelectionConflictIds = useMemo(() => duplicateAdvanceWorkforceIds(advanceSelectedRows), [advanceSelectedRows]);
  const hasAdvanceSelectionConflict = advanceSelectionConflictIds.size > 0;
  const skippedReviewSelectionCount = selectedRows.length - reviewSelectedRows.length;
  const actionSelectionFull = selectable.length > 0 && selectable.every((row) => selected.has(row.id));
  const activeFilterCount = locations.length + designations.length + providers.length + methods.length + mappingStatuses.length + statuses.length + paymentStatuses.length + holds.length + readiness.length + profiles.length + models.length + bankFiles.length + whatsappStatuses.length;
  const tableColumnCount = showSelection ? 11 : 10;
  const actionBusy = reviewState.busy || advanceState.busy || mappingState.busy || bankBusy || redownloadBusy || cancellationBusy || holdBusy || individualHoldBusy || resendState.busy || extensionBusy;

  useEffect(() => {
    setSelected((current) => new Set([...current].filter((id) => selectableIds.has(id))));
  }, [selectableIds]);


  useEffect(() => {
    function handlePayoutInputsChanged(event: Event) {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      setSelected(new Set());
      setExpandedId("");
      setReviewState({
        busy: false,
        error: "",
        notice: detail?.message || "Payout inputs were updated and the worksheet has been refreshed."
      });
    }
    window.addEventListener(WORKFORCE_PAYOUT_INPUTS_CHANGED_EVENT, handlePayoutInputsChanged);
    return () => window.removeEventListener(WORKFORCE_PAYOUT_INPUTS_CHANGED_EVENT, handlePayoutInputsChanged);
  }, []);

  useEffect(() => {
    setSelected(new Set());
    setReviewState({ busy: false, error: "", notice: "" });
    setAdvanceState({ busy: false, error: "", notice: "" });
    setMappingState({ busy: false, error: "", notice: "" });
    setCancellationNotice("");
    setHoldNotice("");
    setPublishDialogOpen(false);
    setSendWhatsAppNotification(false);
    setMappingDialog(null);
  }, [periodStart, periodEnd]);

  useEffect(() => {
    if (!publishDialogOpen) return;
    const dialog = publishDialogRef.current;
    dialog?.querySelector<HTMLElement>("input, button:not([disabled])")?.focus();
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !reviewState.busy) {
        setPublishDialogOpen(false);
        setSendWhatsAppNotification(false);
        requestAnimationFrame(() => publishDialogTriggerRef.current?.focus());
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>(
        "button:not([disabled]), input:not([disabled])"
      )];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [publishDialogOpen, reviewState.busy]);

  useEffect(() => {
    if (!mappingDialogOpen) return;
    const dialog = mappingDialogRef.current;
    dialog?.querySelector<HTMLElement>("textarea, button:not([disabled])")?.focus();
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !mappingState.busy) {
        setMappingDialog(null);
        requestAnimationFrame(() => mappingDialogTriggerRef.current?.focus());
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>(
        "button:not([disabled]), textarea:not([disabled])"
      )];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [mappingDialogOpen, mappingState.busy]);

  useEffect(() => {
    if (!selectAllRef.current) return;
    selectAllRef.current.indeterminate = selectedRows.length > 0 && !actionSelectionFull;
  }, [actionSelectionFull, selectedRows.length]);

  useEffect(() => {
    const tableWrap = tableWrapRef.current;
    const stickyScroll = stickyScrollRef.current;
    if (!tableWrap || !stickyScroll) return;
    const tableWrapElement: HTMLDivElement = tableWrap;
    const stickyScrollElement: HTMLDivElement = stickyScroll;

    let syncing = false;
    function syncFromTable() {
      if (syncing) return;
      syncing = true;
      stickyScrollElement.scrollLeft = tableWrapElement.scrollLeft;
      syncing = false;
    }
    function syncFromSticky() {
      if (syncing) return;
      syncing = true;
      tableWrapElement.scrollLeft = stickyScrollElement.scrollLeft;
      syncing = false;
    }
    function updateStickyScroll() {
      const rect = tableWrapElement.getBoundingClientRect();
      const hasOverflow = tableWrapElement.scrollWidth > tableWrapElement.clientWidth + 1;
      setStickyScrollWidth(tableWrapElement.scrollWidth);
      setStickyScrollFrame({
        left: Math.max(0, rect.left),
        width: Math.max(0, Math.min(window.innerWidth, rect.right) - Math.max(0, rect.left)),
        visible: hasOverflow && rect.top < window.innerHeight - 20 && rect.bottom > 28
      });
      syncFromTable();
    }

    tableWrapElement.addEventListener("scroll", syncFromTable, { passive: true });
    stickyScrollElement.addEventListener("scroll", syncFromSticky, { passive: true });
    window.addEventListener("scroll", updateStickyScroll, { passive: true });
    window.addEventListener("resize", updateStickyScroll);
    const resizeObserver = new ResizeObserver(updateStickyScroll);
    resizeObserver.observe(tableWrapElement);
    const table = tableWrapElement.querySelector("table");
    if (table) resizeObserver.observe(table);
    updateStickyScroll();
    return () => {
      tableWrapElement.removeEventListener("scroll", syncFromTable);
      stickyScrollElement.removeEventListener("scroll", syncFromSticky);
      window.removeEventListener("scroll", updateStickyScroll);
      window.removeEventListener("resize", updateStickyScroll);
      resizeObserver.disconnect();
    };
  }, [expandedId, filtered.length, safePage, visible.length]);

  async function refreshRows(pairs: Array<{ rowId: string; subjectId: string; stationId: string; netAmount?: number }>) {
    if (!pairs.length) return;
    try {
      const firstRow = rows.find(r => r.reviewSubjectId === pairs[0]?.subjectId);
      const response = await fetch("/api/payments/workforce-payouts/row-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audience,
          periodStart,
          periodEnd,
          dependencyHash: firstRow?.publicationDependencyHash ?? "",
          rows: pairs.map(p => ({
            rowId: p.rowId,
            subjectId: p.subjectId,
            stationId: p.stationId,
            netAmount: p.netAmount ?? rows.find(r => r.id === p.rowId)?.netAmount ?? 0
          }))
        })
      });
      if (!response.ok) { router.refresh(); return; }
      const result = await response.json();
      if (!Array.isArray(result.rows) || !result.rows.length) return;
      setRowOverrides((current) => {
        const next = new Map(current);
        for (const updated of result.rows) {
          if (typeof updated.id === "string") {
            next.set(updated.id, { ...next.get(updated.id), ...updated });
          }
        }
        return next;
      });
    } catch {
      router.refresh();
    }
  }

  async function resendWhatsapp() {
    if(!resendDialog || resendState.busy)return;
    setResendState({busy:true,error:"",notice:""});
    try {
      const response=await fetch("/api/payments/workforce-payouts/resend-whatsapp",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({audience,publicationIds:resendDialog.ids,operationId:resendDialog.operationId,confirmed:true})});
      const result=await response.json().catch(()=>null);if(!result)throw Error("The resend outcome is unavailable. Retry this same request before starting another resend.");if(!response.ok)throw Error(result.error || "Unable to queue WhatsApp resends.");
      setResendState({busy:false,error:"",notice:result.message});setResendDialog(null);setSelected(new Set());router.refresh();
    }catch(error){setResendState({busy:false,error:error instanceof Error?error.message:"The outcome is unavailable. Retry this same request before starting another resend.",notice:""});}
  }

  function clearFilters() {
    setLocations([]); setDesignations([]); setProviders([]); setMethods([]); setMappingStatuses([]); setStatuses([]);
    setPaymentStatuses([]); setHolds([]); setReadiness([]); setProfiles([]); setModels([]); setBankFiles([]); setWhatsappStatuses([]); setPage(1);
  }

  useEffect(()=>{
    if(!resendDialog)return;
    const previous=document.activeElement as HTMLElement|null,dialog=resendDialogRef.current;
    dialog?.querySelector<HTMLButtonElement>('button')?.focus();
    const keydown=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&!resendState.busy){event.preventDefault();setResendDialog(null);}
      if(event.key!=='Tab'||!dialog)return;
      const buttons=[...dialog.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
      const first=buttons[0],last=buttons.at(-1);
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
    };
    document.addEventListener('keydown',keydown);return()=>{document.removeEventListener('keydown',keydown);previous?.focus();};
  },[resendDialog,resendState.busy]);

  function toggleBreakup(rowId: string, button: HTMLButtonElement) {
    const opening = expandedId !== rowId;
    setExpandedId(opening ? rowId : "");
    const scrollArea = button.closest<HTMLElement>(".payout-table-wrap");
    if (opening && scrollArea?.scrollLeft) requestAnimationFrame(() => scrollArea.scrollTo({ left: 0, behavior: "smooth" }));
  }

  function exportRows() {
    const exportableRows = displayRows.filter((row) => matchesWorkforcePayoutFilters(row, search, { locations, designations, providers, methods, mappingStatuses, statuses, paymentStatuses, holds, readiness, profiles, models, bankFiles, whatsappStatuses }));
    const csv = buildWorkforcePayoutCsv(exportableRows, subjectLabel);
    const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })); link.download = `${audience}-payouts.csv`; link.click(); URL.revokeObjectURL(link.href);
  }

  function toggleSelected(rowId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(rowId)) next.delete(rowId); else next.add(rowId);
      return next;
    });
    setReviewState((current) => ({ ...current, error: "", notice: "" }));
  }

  function toggleAll() {
    if (actionSelectionFull) {
      setSelected(new Set());
      setReviewState((current) => ({ ...current, error: "", notice: "" }));
      return;
    }
    setSelected(new Set(selectable.map((row) => row.id)));
    setReviewState((current) => ({ ...current, error: "", notice: "" }));
  }

  function publicationSelectionError() {
    if (!reviewSelectedRows.length) return "Select at least one payout to publish.";
    const missingLocations = audience === "helpers"
      ? missingPayoutNotificationLocations(rows, reviewSelectedRows, audience)
      : [];
    if (missingLocations.length) {
      const details = missingLocations
        .map((entry) => `${entry.dropxId}${entry.name ? ` (${entry.name})` : ""}: ${entry.locations.join(", ")}`)
        .join("; ");
      return `Select every publishable location row for each DropX ID. Missing locations: ${details}. Clear or change the filters, then select those rows too.`;
    }
    if (audience === "workforce" && reviewSelectedRows.some((row) => !row.publicationDependencyHash)) {
      return "The payout worksheet version is unavailable. Refresh the page and select the payouts again.";
    }
    return "";
  }

  function openPublishDialog(button: HTMLButtonElement) {
    if (reviewState.busy) return;
    const error = publicationSelectionError();
    if (error) {
      setReviewState({ busy: false, error, notice: "" });
      return;
    }
    publishDialogTriggerRef.current = button;
    setReviewState({ busy: false, error: "", notice: "" });
    setSendWhatsAppNotification(false);
    setDisputeWindowHours(String(DEFAULT_PAYOUT_DISPUTE_HOURS));
    setPublishDialogOpen(true);
  }

  function closePublishDialog() {
    if (reviewState.busy) return;
    setPublishDialogOpen(false);
    setSendWhatsAppNotification(false);
    requestAnimationFrame(() => publishDialogTriggerRef.current?.focus());
  }

  async function sendNotification() {
    if (!reviewSelectedRows.length || reviewState.busy) return;
    const error = publicationSelectionError();
    if (error) {
      setReviewState({ busy: false, error, notice: "" });
      return;
    }
    setReviewState({ busy: true, error: "", notice: "" });
    let completedChunks = 0;
    try {
      const selectedDisputeHours = payoutDisputeHours(disputeWindowHours);
      const requestChunks = chunkPayoutRowsBySubject(reviewSelectedRows, MAX_WORKFORCE_PAYOUT_NOTIFICATION_SELECTION);
      const totals = { submitted: 0, appNotifications: 0, whatsappNotifications: 0 };
      for (const chunk of requestChunks) {
        const response = await fetch("/api/payments/workforce-payouts/send-review", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            periodStart,
            periodEnd,
            sendWhatsAppNotification,
            disputeWindowHours: selectedDisputeHours,
            items: chunk.map((row) => ({
              subjectType: row.reviewSubjectType,
              subjectId: row.reviewSubjectId,
              locationId: row.locationId,
              reviewToken: row.reviewToken,
              calculationSnapshot: audience === "workforce"
                ? buildWorkforcePayoutPublicationSnapshot(
                  row,
                  periodStart,
                  periodEnd,
                  row.publicationDependencyHash ?? ""
                )
                : buildHelperPayoutPublicationSnapshot(row, periodStart, periodEnd)
            }))
          })
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.error ?? `Unable to publish ${subjectLabelLower} payouts.`);
        totals.submitted += Number(payload.submitted ?? chunk.length);
        totals.appNotifications += Number(payload.appNotifications ?? 0);
        totals.whatsappNotifications += Number(payload.whatsappNotifications ?? payload.notifications ?? 0);
        completedChunks += 1;
      }
      setSelected(new Set());
      setPublishDialogOpen(false);
      setSendWhatsAppNotification(false);
      const channelSummary = [
        totals.appNotifications ? `${totals.appNotifications} App notification${totals.appNotifications === 1 ? "" : "s"}` : "",
        totals.whatsappNotifications ? `${totals.whatsappNotifications} WhatsApp notification${totals.whatsappNotifications === 1 ? "" : "s"}` : ""
      ].filter(Boolean).join(" and ");
      setReviewState({
        busy: false,
        error: "",
        notice: `${totals.submitted} ${subjectLabel} payout${totals.submitted === 1 ? "" : "s"} published${channelSummary ? `; ${channelSummary} queued.` : "."}`
      });
      await refreshRows(reviewSelectedRows
        .filter(r => r.reviewSubjectId && r.locationId)
        .map(r => ({ rowId: r.id, subjectId: r.reviewSubjectId!, stationId: r.locationId!, netAmount: r.netAmount })));
    } catch (error) {
      if (completedChunks) {
        setSelected(new Set());
        setPublishDialogOpen(false);
        setSendWhatsAppNotification(false);
        router.refresh();
      }
      const message = error instanceof Error ? error.message : `Unable to publish ${subjectLabelLower} payouts.`;
      setReviewState({ busy: false, error: completedChunks ? `${completedChunks} request batch${completedChunks === 1 ? " was" : "es were"} completed before the next batch failed. The worksheet is refreshing; select the remaining payouts and retry. ${message}` : message, notice: "" });
    }
  }

  async function deductPendingAdvances() {
    if (!advanceSelectedRows.length || advanceState.busy) return;
    if (hasAdvanceSelectionConflict) {
      setAdvanceState({
        busy: false,
        error: "Select one location row per Workforce member before deducting advances.",
        notice: ""
      });
      return;
    }
    const confirmed = window.confirm(
      `Deduct pending advances from ${advanceSelectedRows.length} selected payout${advanceSelectedRows.length === 1 ? "" : "s"}? `
      + "The ADVANCE deduction will use the oldest pending advances first and will never reduce net pay below zero."
    );
    if (!confirmed) return;
    setAdvanceState({ busy: true, error: "", notice: "" });
    setReviewState((current) => ({ ...current, error: "", notice: "" }));
    let completedChunks = 0;
    try {
      const totals = { deducted: 0, updated: 0 };
      for (const chunk of chunkedValues(advanceSelectedRows, ADVANCE_ACTION_REQUEST_CHUNK_SIZE)) {
        const response = await fetch("/api/payments/workforce-payouts/deduct-advances", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            periodStart,
            periodEnd,
            items: chunk.map((row) => ({ workforceId: row.reviewSubjectId, stationId: row.locationId }))
          })
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.error ?? "Unable to deduct pending advances.");
        totals.deducted += Number(payload.deducted ?? 0);
        totals.updated += Number(payload.updated ?? 0);
        completedChunks += 1;
      }
      setSelected(new Set());
      setAdvanceState({
        busy: false,
        error: "",
        notice: totals.updated
          ? `${money(totals.deducted)} deducted from ${totals.updated} payout${totals.updated === 1 ? "" : "s"} under ADVANCE.`
          : "No pending advance could be deducted from the selected payouts."
      });
      await refreshRows(advanceSelectedRows
        .filter(r => r.reviewSubjectId && r.locationId)
        .map(r => ({ rowId: r.id, subjectId: r.reviewSubjectId!, stationId: r.locationId!, netAmount: r.netAmount })));
    } catch (error) {
      if (completedChunks) {
        setSelected(new Set());
        router.refresh();
      }
      const message = error instanceof Error ? error.message : "Unable to deduct pending advances.";
      setAdvanceState({ busy: false, error: completedChunks ? `${completedChunks} advance batch${completedChunks === 1 ? " was" : "es were"} applied before the next batch failed. The worksheet is refreshing. ${message}` : message, notice: "" });
    }
  }

  function openMappingLockDialog(action: "unlock" | "relock", trigger: HTMLButtonElement) {
    const hasTargets = action === "unlock"
      ? mappingUnlockWorkforceIds.length > 0
      : relockTargets.length > 0;
    if (!hasTargets || mappingState.busy) return;
    mappingDialogTriggerRef.current = trigger;
    setMappingState((current) => ({ ...current, error: "", notice: "" }));
    setMappingDialog({ action, explanation: "", operationId: crypto.randomUUID() });
  }

  function closeMappingLockDialog() {
    if (mappingState.busy) return;
    setMappingDialog(null);
    requestAnimationFrame(() => mappingDialogTriggerRef.current?.focus());
  }

  async function submitMappingLockChange() {
    if (!mappingDialog || mappingState.busy) return;
    const explanation = mappingDialog.explanation.trim();
    if (explanation.length < 10 || explanation.length > 500) {
      setMappingState({ busy: false, error: "Enter 10 to 500 characters for the audit record.", notice: "" });
      return;
    }
    const action = mappingDialog.action;
    const targetIds = action === "unlock"
      ? mappingUnlockWorkforceIds
      : relockTargets.map((entry) => entry.id);
    if (!targetIds.length) {
      setMappingState({ busy: false, error: "The mapping lock selection changed. Refresh and try again.", notice: "" });
      return;
    }
    setMappingState({ busy: true, error: "", notice: "" });
    let completedChunks = 0;
    try {
      const totals = { unlocked: 0, relocked: 0, published: 0 };
      const targetChunks = chunkedValues(targetIds, PAYOUT_ACTION_REQUEST_CHUNK_SIZE);
      for (const [index, chunk] of targetChunks.entries()) {
        const response = await fetch("/api/payments/workforce-payouts/mapping-locks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            periodStart,
            periodEnd,
            operationId: index === 0 ? mappingDialog.operationId : crypto.randomUUID(),
            ...(action === "unlock"
              ? { workforceIds: chunk, reason: explanation }
              : { unlockIds: chunk, changeSummary: explanation })
          })
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.error ?? `Unable to ${action} payout mappings.`);
        totals.unlocked += Number(payload.unlocked ?? (action === "unlock" ? chunk.length : 0));
        totals.relocked += Number(payload.relocked ?? (action === "relock" ? chunk.length : 0));
        totals.published += Number(payload.published ?? 0);
        completedChunks += 1;
      }
      setSelected(new Set());
      setMappingDialog(null);
      setMappingState({
        busy: false,
        error: "",
        notice: action === "unlock"
          ? `${totals.unlocked} Workforce mapping${totals.unlocked === 1 ? " is" : "s are"} unlocked for ${publicationPeriodLabel}. Remap the IDs, then relock this period.`
          : `${totals.relocked} mapping unlock${totals.relocked === 1 ? " was" : "s were"} relocked; ${totals.published} revised payout${totals.published === 1 ? " is" : "s are"} now available in DropX One.`
      });
      router.refresh();
      requestAnimationFrame(() => mappingDialogTriggerRef.current?.focus());
    } catch (error) {
      if (completedChunks) {
        setSelected(new Set());
        setMappingDialog(null);
        router.refresh();
      }
      const message = error instanceof Error ? error.message : `Unable to ${action} payout mappings.`;
      setMappingState({
        busy: false,
        error: completedChunks ? `${completedChunks} mapping batch${completedChunks === 1 ? " was" : "es were"} completed before the next batch failed. The worksheet is refreshing. ${message}` : message,
        notice: ""
      });
    }
  }

  return <>
    {readinessOptions && <PaymentReadiness rows={filtered} options={readinessOptions} month={periodStart.slice(0, 7)}
      Filter={PayoutMultiFilter} loading={paymentStatus.loading} failed={paymentStatus.error}
      onOpen={id => {
        const index = filtered.findIndex(row => row.id === id);
        if (index < 0) return;
        setPage(Math.floor(index / pageSize) + 1);
        setExpandedId(id);
        requestAnimationFrame(() => {
          const detail = document.getElementById("payout-breakup-" + id.replace(/[^a-zA-Z0-9_-]/g, "-"));
          detail?.closest(".payout-table-wrap")?.scrollTo({ left: 0 });
          detail?.scrollIntoView({ block: "center" });
        });
      }} />}
    <div className="payout-search-strip">
      <div className="payout-search-area">
        <label>
          <span className="payout-toolbar-label">Search {subjectLabelLower}</span>
          <span className="payout-search-input">
            <Search aria-hidden="true" size={16} />
            <input className="field" type="search" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder={audience === "helpers" ? "DropX ID, helper, designation or location" : "DropX ID, worker, designation or provider ID"} />
          </span>
        </label>
        <div aria-live="polite" className="payout-search-meta">
          <strong>{filtered.length.toLocaleString("en-IN")}</strong> matching {filtered.length === 1 ? "record" : "records"}
          {activeFilterCount ? <span>{activeFilterCount.toLocaleString("en-IN")} active filter{activeFilterCount === 1 ? "" : "s"}</span> : null}
        </div>
      </div>
      {canEdit ? <div className="payout-global-actions">
        {canManageLocks && mappingUnlockWorkforceIds.length > 0 ? <PayoutActionMenu label="Mapping actions">
          {mappingUnlockWorkforceIds.length ? <button className="button secondary" disabled={actionBusy} onClick={(event) => openMappingLockDialog("unlock", event.currentTarget)} type="button">Unlock mapping ({mappingUnlockWorkforceIds.length} {mappingUnlockWorkforceIds.length === 1 ? "ID" : "IDs"})</button> : null}
        </PayoutActionMenu> : null}
        {canProcessPayments ? <PayoutActionMenu label="Bank & payment">
          {audience === "workforce" && (hasAllLocationAccess || holdSelections.holdItems.length > 0 || holdSelections.releaseItems.length > 0) ? <WorkforcePayoutBulkHold
            disabled={actionBusy && !holdBusy}
            holdItems={holdSelections.holdItems}
            onBusyChange={setHoldBusy}
            onCompleted={(action, changed, processed) => {
              setSelected(new Set());
              const unchanged = Math.max(0, processed - changed);
              setHoldNotice(action === "hold"
                ? `${changed.toLocaleString("en-IN")} Workforce payment${changed === 1 ? " is" : "s are"} On Hold.${unchanged ? ` ${unchanged.toLocaleString("en-IN")} already had that status.` : ""}`
                : `${changed.toLocaleString("en-IN")} Workforce payment hold${changed === 1 ? " was" : "s were"} released.${unchanged ? ` ${unchanged.toLocaleString("en-IN")} already had that status.` : ""}`);
            }}
            periodEnd={periodEnd}
            periodStart={periodStart}
            releaseItems={holdSelections.releaseItems}
          /> : null}
          <WorkforcePayoutBankRedownloadButton
            audience={audience}
            disabled={actionBusy && !redownloadBusy}
            onBusyChange={setRedownloadBusy}
            paymentItemIds={processingPaymentItemIds}
            periodEnd={periodEnd}
            periodStart={periodStart}
          />
          <WorkforcePayoutBulkCancellation
            audience={audience}
            disabled={actionBusy && !cancellationBusy}
            items={processingCancellationItems}
            onBusyChange={setCancellationBusy}
            onCompleted={(cancelled) => {
              setSelected(new Set());
              setCancellationNotice(`${cancelled.toLocaleString("en-IN")} processing payment${cancelled === 1 ? " was" : "s were"} cancelled. The outstanding balance is available for a new bank file.`);
            }}
            periodEnd={periodEnd}
            periodStart={periodStart}
          />
          <WorkforcePayoutBankDialog audience={audience} banks={banks} disabled={actionBusy && !bankBusy} onBusyChange={setBankBusy} payoutRows={bankPayoutRows} periodEnd={periodEnd} periodStart={periodStart} publicationRefreshCount={selectedBankRefreshPendingCount} totalAmount={bankTotalAmount} />
        </PayoutActionMenu> : null}
        <button className="button secondary" type="button" onClick={exportRows}>Export full CSV</button>
      </div> : null}
    </div>
    {resendState.notice ? <div className="payout-inline-message success" role="status">{resendState.notice}</div> : null}
    {reviewState.error || reviewState.notice ? <div aria-live="polite" className={`payout-inline-message ${reviewState.error ? "error" : "success"}`}>{reviewState.error || reviewState.notice}</div> : null}
    {mappingState.error || mappingState.notice ? <div aria-live="polite" className={`payout-inline-message ${mappingState.error ? "error" : "success"}`}>{mappingState.error || mappingState.notice}</div> : null}
    {cancellationNotice ? <div aria-live="polite" className="payout-inline-message success">{cancellationNotice}</div> : null}
    {holdNotice ? <div aria-live="polite" className="payout-inline-message success">{holdNotice}</div> : null}
    {mappingUnlocks.length ? <div className="payout-inline-message" role="status"><strong>{mappingUnlocks.length} mapping {mappingUnlocks.length === 1 ? "correction is" : "corrections are"} open for this period.</strong> The last stable payout remains in DropX One as revising until you relock and republish. <span>{mappingUnlocks.slice(0, 5).map((entry) => entry.dropxId || entry.name).join(", ")}{mappingUnlocks.length > 5 ? ` and ${mappingUnlocks.length - 5} more` : ""}.</span></div> : null}
    {advanceState.error || advanceState.notice ? <div aria-live="polite" className={`payout-inline-message ${advanceState.error ? "error" : "success"}`}>{advanceState.error || advanceState.notice}</div> : null}
    {canProcessPayments && selectedRows.length > 0 && selectedBankUnavailableCount > 0 ? <div aria-live="polite" className="payout-inline-message warn">
      <strong>{bankPayoutRows.length > 0 ? `${bankPayoutRows.length.toLocaleString("en-IN")} eligible payout${bankPayoutRows.length === 1 ? "" : "s"} can be downloaded.` : "No selected payout is currently eligible for a new bank file."}</strong>{" "}
      {selectedBankUnavailableCount.toLocaleString("en-IN")} selected row{selectedBankUnavailableCount === 1 ? " is" : "s are"} excluded by the status, balance, profile, PAN, hold or publication checks shown in the table. Eligible rows remain available and are not blocked by the excluded selection.
    </div> : null}
    {selectedBankRefreshPendingCount ? <div aria-live="polite" className="payout-inline-message warn"><strong>{selectedBankRefreshPendingCount} selected payout row{selectedBankRefreshPendingCount === 1 ? " has" : "s have"} a publication refresh pending.</strong> The refresh runs before bank-file generation, then the row balance and every payment eligibility rule are checked again. No stale publication will be paid.</div> : null}
    {paymentStatus.loading ? <div className="payout-inline-message payout-payment-status-loading">
      <div className="payout-payment-status-progress-label">
        <span>Loading payment status and bank readiness…</span>
        <span>{paymentStatus.loaded.toLocaleString("en-IN")} of {paymentStatus.total.toLocaleString("en-IN")} loaded</span>
      </div>
      <progress aria-label="Payment statuses loaded" max={paymentStatus.total} value={paymentStatus.loaded} />
    </div> : paymentStatus.error ? <p className="subtle" role="status">Some payment statuses could not load. <button className="button secondary" onClick={paymentStatus.retry} type="button">Retry payment status</button></p> : null}
    <div aria-label="Payout filters" className="payout-filter-panel" id="payout-filter-panel">
      <PayoutMultiFilter allLabel="All allocated locations" label="Location" onChange={(values) => { setLocations(values); setPage(1); }} options={locationOptions} selected={locations} />
      <PayoutMultiFilter allLabel="All designations" label="Designation" onChange={(values) => { setDesignations(values); setPage(1); }} options={designationOptions} selected={designations} />
      <PayoutMultiFilter allLabel="All providers" label="Provider" onChange={(values) => { setProviders(values); setPage(1); }} options={providerOptions} selected={providers} />
      <PayoutMultiFilter allLabel="All methods" label="Payment method" onChange={(values) => { setMethods(values); setPage(1); }} options={methodOptions} selected={methods} />
      <PayoutMultiFilter allLabel="All mapping statuses" label="Mapping status" onChange={(values) => { setMappingStatuses(values); setPage(1); }} options={mappingStatusOptions} selected={mappingStatuses} />
      <PayoutMultiFilter allLabel="All statuses" label="Review status" onChange={(values) => { setStatuses(values); setPage(1); }} options={statusOptions} selected={statuses} />
      <PayoutMultiFilter allLabel="All payments" label="Payment status" onChange={(values) => { setPaymentStatuses(values); setPage(1); }} options={facets.values("paymentStatus").filter(v => v !== WORKFORCE_PAYOUT_FILTER_NONE)} selected={paymentStatuses} />
      <PayoutMultiFilter allLabel="All holds" label="Hold" onChange={(values) => { setHolds(values); setPage(1); }} options={facets.values("hold").filter(v => v !== WORKFORCE_PAYOUT_FILTER_NONE)} selected={holds} />
      <PayoutMultiFilter allLabel="All readiness" label="Payment readiness" onChange={(values) => { setReadiness(values); setPage(1); }} options={facets.values("readiness").filter(v => v !== WORKFORCE_PAYOUT_FILTER_NONE)} selected={readiness} />
      <PayoutMultiFilter allLabel="All profiles" label="Profile status" onChange={(values) => { setProfiles(values); setPage(1); }} options={facets.values("profile").filter(v => v !== WORKFORCE_PAYOUT_FILTER_NONE)} selected={profiles} />
      <PayoutMultiFilter allLabel="All models" label="Model" onChange={(values) => { setModels(values); setPage(1); }} options={facets.values("model").filter(v => v !== WORKFORCE_PAYOUT_FILTER_NONE)} selected={models} />
      <PayoutMultiFilter allLabel="All bank readiness" label="Bank file" onChange={(values) => { setBankFiles(values); setPage(1); }} options={facets.values("bankFile").filter(v => v !== WORKFORCE_PAYOUT_FILTER_NONE)} selected={bankFiles} />
      <PayoutMultiFilter allLabel="All WhatsApp statuses" label="WhatsApp Status" disabled={!rows.some(row=>row.whatsappPublicationId) && !whatsappStatuses.length} onChange={(values)=>{setWhatsappStatuses(values);setPage(1);}} options={facets.values("whatsapp").filter(v=>["Sent","Skipped"].includes(v))} selected={whatsappStatuses} />
      <button className="button secondary" disabled={!activeFilterCount} onClick={clearFilters} type="button">Clear filters</button>
    </div>
    {selectedRows.length ? <div aria-label="Selected payout actions" className="payout-selection-bar">
      <div className="payout-selection-summary">
        <strong>{selectedRows.length.toLocaleString("en-IN")} selected</strong>
        {canProcessPayments ? <span>{bankPayoutRows.length.toLocaleString("en-IN")} bank eligible</span> : null}
        {skippedReviewSelectionCount ? <span>{reviewSelectedRows.length} of {selectedRows.length} selected eligible for publishing</span> : null}
      </div>
      <div className="payout-selection-actions">
          {canManageLocks && relockTargets.length ? <button className="button" disabled={actionBusy} onClick={(event) => openMappingLockDialog("relock", event.currentTarget)} type="button">Relock &amp; republish selected ({relockTargets.length})</button> : null}
        {(manualSelectedRows.length || advanceSelectedRows.length) ? <PayoutActionMenu label="Edit selected">
          {canManuallyEdit && manualSelectedRows.length ? <WorkforcePayoutManualEditor audience={audience} buttonLabel="Edit payout inputs" fromDate={periodStart} selectedRows={manualSelectedRows.map((row) => ({ id: row.id, dropxId: row.dropxId, name: row.name, location: row.location, locationId: row.locationId, status: row.status, ...manualAttendancePeriod(row, periodStart, periodEnd) }))} toDate={periodEnd} /> : null}
          {canDeductAdvances ? <button className="button secondary" disabled={!advanceSelectedRows.length || hasAdvanceSelectionConflict || actionBusy} onClick={deductPendingAdvances} title={hasAdvanceSelectionConflict ? "Select one location row per Workforce member to deduct pending advances." : undefined} type="button">{advanceState.busy ? "Deducting…" : `Deduct pending advances${advanceSelectedRows.length ? ` (${advanceSelectedRows.length})` : ""}`}</button> : null}
        </PayoutActionMenu> : null}
        {canEdit && !(canManageLocks && relockTargets.length && !reviewSelectedRows.length) ? <button className="button" disabled={!canPublish || !reviewSelectedRows.length || actionBusy} onClick={(event) => openPublishDialog(event.currentTarget)} title={!canPublishNotifications ? "Publish Payment is unavailable for this account." : !canPublishPeriod ? "Choose a valid payout date range." : skippedReviewSelectionCount ? `${skippedReviewSelectionCount} selected payout${skippedReviewSelectionCount === 1 ? " is" : "s are"} available for manual editing but not eligible for publishing; only the eligible count will be submitted.` : undefined} type="button">{reviewState.busy ? "Publishing…" : `Publish Payment${reviewSelectedRows.length ? ` (${reviewSelectedRows.length})` : ""}`}</button> : null}
        {canResendWhatsapp ? <button className="button secondary" type="button" disabled={actionBusy || !resendSelectedRows.length || resendSelectedRows.length>200 || new Set(resendSelectedRows.map(r=>r.reviewSubjectId)).size>100} title="Select up to 100 recipients and 200 published rows" onClick={()=>{setResendState({busy:false,error:"",notice:""});setResendDialog({ids:[...new Set(resendSelectedRows.map(r=>r.whatsappPublicationId!))],recipients:new Set(resendSelectedRows.map(r=>r.reviewSubjectId)).size,operationId:crypto.randomUUID()});}}>Resend WhatsApp</button> : null}
        <button className="button secondary" disabled={actionBusy} onClick={() => setSelected(new Set())} type="button">Clear selection</button>
        {audience === "workforce" && canPublish ? <ExtendPayoutDisputeWindow publicationIds={[...new Set(selectedRows.flatMap(row => row.whatsappPublicationId ? [row.whatsappPublicationId] : []))]} disabled={actionBusy} onBusyChange={setExtensionBusy} /> : null}
      </div>
    </div> : showSelection ? <div className="payout-selection-hint">
      <span>Select one or more rows to edit, publish, hold or prepare payments.</span>
      <span>Use the header checkbox to select every matching eligible row.</span>
    </div> : null}
    <div className="table-wrap payout-table-wrap" ref={tableWrapRef}>
      <ReportTable className="workforce-payout-table workforce-payout-detail-table payout-view-overview">
        <caption className="sr-only">{subjectLabel} payout totals</caption>
        <thead><tr>
          {showSelection ? <th className="payout-select-cell" scope="col"><input aria-label={`Select all matching ${subjectLabelLower} payouts for available actions`} checked={actionSelectionFull} disabled={!selectable.length || actionBusy} onChange={toggleAll} ref={selectAllRef} type="checkbox" /></th> : null}
          <th className="payout-sticky-id" scope="col">DropX ID</th>
          <th className="payout-sticky-worker" scope="col">{subjectLabel} / payment source</th>
          <th scope="col">Assignment</th>
          <th scope="col">Allocation</th>
          <th scope="col">Payment Method</th>
          <th className="work-days-group" scope="col">Work Days</th>
          <th className="payout-money" scope="col">Gross / deductions</th>
          <th className="payout-money" scope="col">Net Pay</th>
          <th scope="col">Status</th>
          <th scope="col"><span className="sr-only">Details</span></th>
        </tr></thead>
        <tbody>
          {visible.length ? visible.flatMap((row) => {
            const expanded = expandedId === row.id;
            const detailId = `payout-breakup-${row.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
            const reviewDays = row.dailyBreakdown.filter(day => day.deliveryReview);
            const fuelDays = row.dailyBreakdown.filter(day => day.routeFuel);
            const paymentTotals = row.productionBreakdown.filter((item) => item.amount !== 0 || item.reportedCount !== undefined || (isKilometreField(item.code) && fuelDays.length > 0));
            const deductionTotals = row.deductionBreakdown.filter((item) => item.amount !== 0);
            const deductionDisplay = groupWorkforceDeductionDisplay(deductionTotals);
            const paymentBalanceAvailable = row.paymentSummary
              ? audience === "helpers" || isWorkforcePayoutPaymentBalanceAvailable(row.paymentSummary)
              : false;
            const paymentEligibilityLabel = row.paymentSummary
              ? workforcePayoutPaymentEligibilityLabel(row.paymentSummary)
              : null;
            const preliminaryBankBalance = preliminaryBankBalances.get(row.id) ?? 0;
            const refreshBeforeBankFile = publicationRefreshPending(row);
            const displayStatus = audience === "helpers" && row.status.trim().toLowerCase() === "ready for review"
              ? "Ready for Payment"
              : row.status;
            const individualHoldProfileId = String(row.reviewSubjectId ?? "").trim().toLowerCase();
            const individualHoldTarget = payoutHoldSelectionTarget(row, audience, hasAllLocationAccess);
            const individualHoldBlockedByProcessing = Boolean(individualHoldProfileId && processingHoldSubjectIds.has(`${individualHoldProfileId}|${row.locationId??""}`));
            const canManageIndividualHold = canProcessPayments
              && canViewPaymentHistory
              && Boolean(row.reviewSubjectId && row.locationId && row.paymentSummary)
              && Boolean(individualHoldTarget)
              && canChangePayoutHold(row)
              && !individualHoldBlockedByProcessing;
            const hasRowAdvanceSelectionConflict = Boolean(row.reviewSubjectId && advanceSelectionConflictIds.has(row.reviewSubjectId));
            const paymentHistory = canViewPaymentHistory && row.reviewSubjectId && row.locationId && row.paymentSummary ? <WorkforcePayoutPaymentHistoryButton audience={audience} canManageStatus={canProcessPayments} historyCount={row.paymentSummary.historyCount} periodEnd={periodEnd} periodStart={periodStart} stationId={row.locationId} subjectLabel={`${row.dropxId || row.name} · ${row.name} · ${row.location}`} workforceId={row.reviewSubjectId} /> : null;
            const useProcessingPaymentHistory = Boolean(paymentHistory)
              && canProcessPayments
              && isPayoutProcessing(row)
              && !canCancelProcessingPayment(row);
            const selectionTitle = useProcessingPaymentHistory
                ? "Use Payment history to check whether the original batch can be downloaded."
                : hasRowAdvanceSelectionConflict
                ? "More than one selected location row belongs to this Workforce member. Keep one row only for advance deduction; Publish Payment requires all publishable location rows."
                : canProcessPayments && canCancelProcessingPayment(row)
                  ? "Available for re-download or cancellation under Bank & payment."
                : refreshBeforeBankFile
                  ? "Available for bank-file action. The publication refreshes first, then current balance and payment eligibility are checked again."
                : !canSendPayoutForReview(row, audience) && canDeductAdvances && canDeductAdvanceFromPayout(row)
                  ? canManuallyEdit && canManuallyEditPayout(row)
                    ? "Available for advance deduction or manual payout input editing."
                    : "Available for advance deduction only."
                  : canManuallyEdit && !canSendPayoutForReview(row, audience) && canManuallyEditPayout(row)
                    ? "Available for manual payout input editing."
                  : undefined;
            const attendanceRanges = [...new Map(row.dailyBreakdown.flatMap((day) => day.attendanceRange ? [[
              `${day.attendanceRange.basis}|${day.attendanceRange.effectiveFrom}|${day.attendanceRange.effectiveTo}`,
              day.attendanceRange
            ] as const] : [])).values()];
            return [
              <tr key={row.id} className={row.mappingStatus === "ID not mapped" || row.mappingStatus === "Mapping conflict" || row.mappingStatus === "Payment setup conflict" ? "payout-id-unmapped" : audience === "workforce" && row.panAadhaarStatus === "NOT LINKED" ? "payout-pan-aadhaar-unlinked" : undefined}>
                {showSelection ? <td className="payout-select-cell"><input aria-label={`Select ${row.dropxId || row.name} for payout actions`} checked={selected.has(row.id)} disabled={actionBusy || !selectableIds.has(row.id)} onChange={() => toggleSelected(row.id)} title={selectionTitle} type="checkbox" /></td> : null}
                <td className="payout-sticky-id">{row.dropxId ? <><strong>{row.dropxId}</strong><small className="payout-dropx-status" title={`DropX ID status: ${row.dropxStatus}`}>{row.dropxStatus}</small></> : <span className="sr-only">No DropX ID mapped</span>}</td>
                <td className="payout-sticky-worker"><strong>{row.name}</strong><small title={`${row.providerMemberName} · ${row.providerMemberId}`}>{row.providerMemberName} · {row.providerMemberId}</small></td>
                <td className="payout-assignment"><strong>{row.location}</strong><small>{row.designation || "No designation"}</small></td>
                <td><strong>{row.provider}</strong><small>{row.model}</small></td>
                <td>{row.paymentDetailsAvailable ? <strong>{row.paymentMethod}</strong> : <span className="sr-only">Payment method unavailable</span>}</td>
                <td className="work-days-cell">{row.paymentDetailsAvailable ? <><strong>{workDaysDisplay(row.workDays, row.workDaysSource)}</strong><small>{row.workDaysSource}</small></> : null}</td>
                <td className="payout-money payout-gross-cell">{row.paymentDetailsAvailable ? <><strong>{money(row.grossPayment)}</strong><small className={row.deductions ? "negative" : undefined}>{row.deductions ? `- ${money(row.deductions)} deductions` : "No deductions"}</small></> : null}</td>
                <td className="payout-money payout-net-pay">{row.paymentDetailsAvailable ? <><strong>{money(row.netAmount)}</strong>{row.paymentSummary ? <small className="payout-payment-balance">{row.paymentSummary.processingAmount > 0 ? <span>Published location net {exactMoney(row.paymentSummary.currentNetAmount)}</span> : null}<span>Paid {exactMoney(row.paymentSummary.paidAmount)}</span>{row.paymentSummary.processingAmount > 0 ? <span>Processing {exactMoney(row.paymentSummary.processingAmount)}</span> : null}{refreshBeforeBankFile ? <span>Preliminary balance {exactMoney(preliminaryBankBalance)}</span> : paymentBalanceAvailable ? <span>Balance payable {exactMoney(row.paymentSummary.balancePayable)}</span> : <span>Balance payable —</span>}{refreshBeforeBankFile ? <span>Refresh before bank file · eligibility rechecked</span> : paymentEligibilityLabel ? <span className="negative" style={{ maxInlineSize: "14rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={row.paymentSummary.eligibilityMessage ?? paymentEligibilityLabel}>{paymentEligibilityLabel}</span> : null}{row.paymentSummary.overpaidAmount > 0 ? <span className="negative">Overpaid {exactMoney(row.paymentSummary.overpaidAmount)}</span> : null}</small> : null}</> : null}</td>
                <td><div className="payout-status-stack">{row.crossStationPay && <span className="status-pill warn" title={[
                  row.crossStationPay.dates.length ? "Fixed and per-packet pay on " + row.crossStationPay.dates.join(", ") : "",
                  row.crossStationPay.pendingDates.length ? "Attendance pending on " + row.crossStationPay.pendingDates.join(", ") : ""
                ].filter(Boolean).join(" · ")}>Check fixed and per-packet pay</span>}{reviewDays.length > 0 && <span className="status-pill warn">{reviewDays.length} low-delivery days</span>}{row.mappingStatus === "Payment setup conflict" ? <span className="status-pill bad">Payment setup conflict</span> : null}<span className={`status-pill ${statusTone(displayStatus)}`}>{displayStatus}</span>{refreshBeforeBankFile && displayStatus !== "Publication refresh pending" ? <span className="status-pill warn">Publication refresh pending</span> : null}{audience === "workforce" && row.paymentDetailsAvailable && row.panAadhaarStatus ? <span className={`status-pill ${row.panAadhaarStatus === "LINKED" ? "good" : "warn"}`}>{row.panAadhaarStatus === "LINKED" ? "PAN linked" : "PAN not linked"}</span> : null}</div></td>
                <td className="payout-row-open-cell">{useProcessingPaymentHistory ? paymentHistory : null}<button aria-controls={detailId} aria-expanded={expanded} className="button secondary compact" onClick={(event) => toggleBreakup(row.id, event.currentTarget)} type="button">{expanded ? "Close" : "Breakup"}</button></td>
              </tr>,
              expanded ? <tr className="payout-total-detail-row" key={`${row.id}-totals`}>
                <td colSpan={tableColumnCount}>
                  <section className="payout-total-detail" id={detailId}>
                    <header className="payout-detail-header">
                      <div className="payout-detail-identity">
                        <span><small>DropX associate</small><strong>{row.name}</strong></span>
                        <span><small>Partner ID</small><strong>{row.providerMemberId}</strong></span>
                        <span><small>Partner name</small><strong>{row.providerMemberName}</strong></span>
                      </div>
                      <div className="payout-detail-actions">
                        <PaymentAllocationHistoryButton entries={row.history} subjectLabel={`${row.dropxId || row.providerMemberId || row.name} · ${row.name}`} />
                        {canManageIndividualHold ? <WorkforcePayoutBulkHold
                          audience={audience}
                          disabled={actionBusy && !individualHoldBusy}
                          holdItems={isPayoutOnHold(row) || !individualHoldTarget ? [] : [individualHoldTarget]}
                          mode="single"
                          onBusyChange={setIndividualHoldBusy}
                          onCompleted={(action, changed) => setHoldNotice(action === "hold"
                            ? changed ? `${row.dropxId || row.name} is On Hold.` : `${row.dropxId || row.name} was already On Hold.`
                            : changed ? `${row.dropxId || row.name} payment hold was released.` : `${row.dropxId || row.name} hold was already released.`)}
                          periodEnd={periodEnd}
                          periodStart={periodStart}
                          releaseItems={isPayoutOnHold(row) && individualHoldTarget ? [individualHoldTarget] : []}
                        /> : null}
                        {useProcessingPaymentHistory ? null : paymentHistory}
                      </div>
                    </header>
                    {row.paymentDetailsAvailable ? <><div className="payout-breakup-summary">
                      <span><small>Gross payment</small><strong>{money(row.grossPayment)}</strong></span>
                      <span><small>Gross deductions</small><strong className={row.deductions ? "negative" : undefined}>{row.deductions ? `- ${money(row.deductions)}` : money(0)}</strong></span>
                      <span><small>Net pay</small><strong>{money(row.netAmount)}</strong></span>
                    </div>
                    {attendanceRanges.length ? <div className="payout-breakup-summary">
                      {attendanceRanges.map((range) => <span key={`${range.basis}|${range.effectiveFrom}|${range.effectiveTo}`}>
                        <small>Uploaded attendance range</small>
                        <strong>{units(range.quantity)} work {range.basis} · {dateLabel(range.effectiveFrom)}–{dateLabel(range.effectiveTo)}</strong>
                      </span>)}
                    </div> : null}
                    {reviewDays.length > 0 && <details className="payout-breakup-summary"><summary>Review low-delivery days · pay is included</summary><ul>{reviewDays.map(day => <li key={day.date}>{dateLabel(day.date)}: {day.deliveryReview!.deliveries} deliveries · below {day.deliveryReview!.threshold}</li>)}</ul></details>}
                    <div className="payout-total-groups">
                      <section className="payout-total-group">
                        <h3>Payment totals</h3>
                        <div className="table-wrap payout-total-table-wrap">
                          <ReportTable>
                            <caption className="sr-only">Payment-head totals for {row.name}</caption>
                            <thead><tr><th scope="col">Payment</th><th className="payout-money" scope="col">Units</th><th className="payout-money" scope="col">Rate</th><th className="payout-money" scope="col">Amount</th></tr></thead>
                            <tbody>
                              {paymentTotals.map((item) => <tr key={`${item.code}|${item.componentType}|${item.rate}|${item.reportedCount === undefined ? "standard" : `${item.thresholdPeriod}|${item.thresholdMinimum}|${item.thresholdConfigurationMissing === true}`}`}>
                                <td>
                                  {isKilometreField(item.code) && fuelDays.length > 0 ? <details>
                                    <summary><strong>{item.label}</strong></summary>
                                    <p>Station departure + delivery journey + station return, from the Amazon GPS trail where it is complete, otherwise roads between Amazon delivery scans. Finalised after the work day closes.</p>
                                    <div className="table-wrap"><ReportTable aria-label="Day-wise fuel allowance breakdown">
                                      <thead><tr><th scope="col">Day</th><th scope="col">Route km</th><th scope="col">Rate / km</th><th scope="col">Fuel allowance</th><th scope="col">Source / status</th></tr></thead>
                                      <tbody>{fuelDays.filter(day => day.routeFuel!.rate === item.rate).map(day => {
                                        const fuel = day.routeFuel!;
                                        return <tr key={day.date}>
                                          <td>{dateLabel(day.date)}</td>
                                          <td>{fuel.km === null ? "Pending" : `${routeKm(fuel.km)} km`}</td>
                                          <td>{rateMoney(fuel.rate)}</td>
                                          <td>{fuel.amount === null ? "Pending" : exactMoney(fuel.amount)}</td>
                                          <td>{fuel.status === "pending" ? routePendingLabel(fuel.reason) : fuel.source === "manual" ? "Uploaded units" : `Station ${routeKm(fuel.departureKm ?? 0)} + delivery ${routeKm(fuel.deliveryKm ?? 0)} + return ${routeKm(fuel.returnKm ?? 0)} km`}</td>
                                        </tr>;
                                      })}</tbody>
                                    </ReportTable></div>
                                  </details> : <strong>{item.label}</strong>}
                                  {item.reportedCount !== undefined ? <small>{item.thresholdConfigurationMissing
                                    ? "Combined threshold · minimum not saved"
                                    : `${item.thresholdPeriod === "month" ? "Monthly" : "Daily"} combined minimum · ${units(item.thresholdMinimum ?? 0)} units`}</small> : null}
                                </td>
                                <td className="payout-money">{item.reportedCount === undefined
                                  ? units(item.count)
                                  : <span className="payout-threshold-units">
                                    <span><small>Reported Units</small><strong>{units(item.reportedCount)}</strong></span>
                                    <span><small>Threshold / Excluded Units</small><strong>{units(item.thresholdDeducted ?? 0)}</strong></span>
                                    <span><small>Payable Units</small><strong>{units(item.count)}</strong></span>
                                  </span>}{item.componentType === "production" ? <PayoutCountDetails row={row} item={item} canEdit={canEdit} /> : item.schedule && ["per_day", "per_hour", "per_month"].includes(item.schedule) ? <PayoutAttendanceDetails row={row} item={item} /> : null}</td>
                                <td className="payout-money">{rateMoney(item.rate)}</td>
                                <td className="payout-money"><strong>{money(item.amount)}</strong></td>
                              </tr>)}
                              {(row.additionalPaymentBreakdown ?? []).filter((item) => item.amount !== 0).map((item) => <tr key={`additional-${item.fieldId}`}>
                                <td><strong>{item.label}</strong><small>{item.code} · Additional payment</small></td>
                                <td className="payout-money">{item.calculationType === "manual_amount" ? "—" : units(item.inputValue)}</td>
                                <td className="payout-money">{item.rateValue === null ? "—" : rateMoney(item.rateValue)}</td>
                                <td className="positive payout-money"><strong>+ {money(item.amount)}</strong></td>
                              </tr>)}
                              {(row.incentiveBreakdown ?? []).filter((item) => item.amount !== 0 || item.code === "DA_ATTENDANCE").map((item) => <tr key={`incentive-${item.planId}`}>
                                <td><strong>{item.label}</strong><small>{item.cycles.map((cycle) => cycle.attendanceRequired !== undefined ? `${cycle.cycleLabel}: ${cycle.attendanceRequired ? `${cycle.presentDays ?? 0}/${cycle.minimumPresentDays ?? 0} present` : ""}${cycle.attendanceRequired && cycle.reportingTimeRequired ? " · " : ""}${cycle.reportingTimeRequired ? `${cycle.lateDays ?? 0}/${cycle.allowedLateDays ?? 0} cutoff misses · by ${cycle.reportingTime} IST` : ""}${cycle.rewardType === "per_shipment" ? ` · ${cycle.shipmentCount ?? 0} shipments` : ""}` : cycle.denominator !== null ? `${cycle.cycleLabel}: ${cycle.numerator}/${cycle.denominator} (${cycle.metricValue.toFixed(2)}%)` : `${cycle.cycleLabel}: ${cycle.metricValue}`).join(" · ")}</small></td>
                                <td className="payout-money">Incentive</td>
                                <td className="payout-money">—</td>
                                <td className="positive payout-money"><strong>+ {money(item.amount)}</strong></td>
                              </tr>)}
                              {row.additions && !(row.additionalPaymentBreakdown ?? []).some((item) => item.amount !== 0) ? <tr><td><strong>Additional payments</strong></td><td className="payout-money">—</td><td className="payout-money">—</td><td className="positive payout-money"><strong>+ {money(row.additions)}</strong></td></tr> : null}
                              {!paymentTotals.length && !row.additions && !row.incentiveAmount ? <tr><td className="empty-cell" colSpan={4}>No payment amount for this period.</td></tr> : null}
                            </tbody>
                            <tfoot><tr><th colSpan={3} scope="row">Gross payment</th><td className="payout-money"><strong>{money(row.grossPayment)}</strong></td></tr></tfoot>
                          </ReportTable>
                        </div>
                      </section>
                      <section className="payout-total-group">
                        <h3>Deduction totals</h3>
                        <div className="table-wrap payout-total-table-wrap">
                          <ReportTable>
                            <caption className="sr-only">Deduction-head totals for {row.name}</caption>
                            <thead><tr><th scope="col">Deduction</th><th className="payout-money" scope="col">Total</th></tr></thead>
                            <tbody>
                              {deductionDisplay.otherGroups.map((item) => <tr key={item.code}>
                                <td><details><summary><strong>{item.label}</strong> · {item.details.length} entr{item.details.length === 1 ? "y" : "ies"} · Expand details</summary>
                                  <ReportTable aria-label={`${item.label} breakdown`}><thead><tr><th>Deduction / period</th><th>Saved remarks</th><th>Amount</th></tr></thead><tbody>
                                    {item.details.map((detail, index) => <tr key={detail.id || `${item.code}-${index}`}>
                                      <td>{detail.label}{detail.effectiveFrom ? <small className="subtle"> · {dateLabel(detail.effectiveFrom)}{detail.effectiveTo ? ` – ${dateLabel(detail.effectiveTo)}` : ""}</small> : null}</td>
                                      <td style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{detail.remark || "No saved remark"}</td>
                                      <td className="negative payout-money">− {money(detail.amount)}</td>
                                    </tr>)}
                                  </tbody></ReportTable>
                                </details></td>
                                <td className="negative payout-money"><strong>− {money(item.amount)}</strong></td>
                              </tr>)}
                              {deductionDisplay.advances.length ? <tr>
                                <td><details><summary><strong>Advance</strong> · {deductionDisplay.advances.length} deduction{deductionDisplay.advances.length === 1 ? "" : "s"} · Expand details</summary>
                                  <ReportTable aria-label="Advance deduction breakdown"><thead><tr><th>Advance / reference</th><th>Deducted</th></tr></thead><tbody>
                                    {deductionDisplay.advances.map((item, index) => <tr key={item.recoveryKey || `${item.code}-${index}`}><td>{item.label}{item.recoveryKey ? <small className="subtle"> · {item.recoveryKey.startsWith("ADVANCE:") ? `ADV-${item.recoveryKey.slice(8, 16)}` : item.recoveryKey}</small> : null}</td><td className="negative payout-money">− {money(item.amount)}</td></tr>)}
                                  </tbody></ReportTable>
                                </details></td>
                                <td className="negative payout-money"><strong>− {money(deductionDisplay.advanceTotal)}</strong></td>
                              </tr> : null}
                              {deductionDisplay.losses.length ? <tr>
                                <td><details><summary><strong>Shipment loss</strong> · {deductionDisplay.losses.length} deduction{deductionDisplay.losses.length === 1 ? "" : "s"} · Expand details</summary>
                                  <ReportTable aria-label="Shipment loss breakdown"><thead><tr><th>Shipment / loss period</th><th>Deducted</th></tr></thead><tbody>
                                    {deductionDisplay.losses.map((item, index) => <tr key={item.recoveryKey || `${item.code}-${index}`}><td>{item.label.replace(/^Loss recovery · /, "")}</td><td className="negative payout-money">− {money(item.amount)}</td></tr>)}
                                  </tbody></ReportTable>
                                </details></td>
                                <td className="negative payout-money"><strong>− {money(deductionDisplay.lossTotal)}</strong></td>
                              </tr> : null}
                              {!deductionTotals.length ? <tr><td className="empty-cell" colSpan={2}>No deductions for this period.</td></tr> : null}
                            </tbody>
                            <tfoot><tr><th scope="row">Gross deductions</th><td className={`${row.deductions ? "negative " : ""}payout-money`}><strong>{row.deductions ? `- ${money(row.deductions)}` : money(0)}</strong></td></tr></tfoot>
                          </ReportTable>
                        </div>
                      </section>
                    </div></> : <div className="payout-inline-message">Payment calculation details will appear after this row has a valid mapping and payment setup. Allocation history remains available above.</div>}
                  </section>
                </td>
              </tr> : null
            ].filter(Boolean) as ReactElement[];
          }) : <tr><td className="empty-cell" colSpan={tableColumnCount}>No {subjectLabelLower} payouts match the selected period and filters.</td></tr>}
        </tbody>
      </ReportTable>
    </div>
    <div
      aria-label={`${subjectLabel} payout horizontal scrollbar`}
      className={`payout-sticky-scroll ${stickyScrollFrame.visible ? "visible" : ""}`}
      ref={stickyScrollRef}
      role="region"
      style={{ left: stickyScrollFrame.left, width: stickyScrollFrame.width }}
      tabIndex={stickyScrollFrame.visible ? 0 : -1}
    >
      <div style={{ width: stickyScrollWidth }} />
    </div>
    {resendDialog ? <div className="modal-backdrop confirmation-backdrop" role="presentation"><section className="modal-panel confirmation-dialog" role="alertdialog" aria-modal="true" aria-labelledby="resend-whatsapp-title" aria-describedby="resend-whatsapp-description" ref={resendDialogRef}>
      <div className="panel-head"><h2 id="resend-whatsapp-title">Resend WhatsApp?</h2></div><div className="panel-body"><p id="resend-whatsapp-description">Send the selected published payout details to <strong>{resendDialog.recipients} recipient{resendDialog.recipients===1?"":"s"}</strong>? People already sent a message will receive another one. Payment amounts and the original review deadline remain unchanged.</p>{resendState.error ? <p role="alert" className="payout-inline-message error">{resendState.error}</p> : null}</div>
      <div className="form-actions"><button className="button secondary" type="button" disabled={resendState.busy} onClick={()=>setResendDialog(null)}>Cancel</button><button className="button" type="button" disabled={resendState.busy} onClick={resendWhatsapp}>{resendState.busy?"Queuing…":"Confirm resend"}</button></div>
    </section></div> : null}
    {publishDialogOpen ? <div className="modal-backdrop confirmation-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closePublishDialog(); }} role="presentation">
      <section aria-describedby="publish-payment-dialog-description" aria-labelledby="publish-payment-dialog-title" aria-modal="true" className="modal-panel confirmation-dialog" ref={publishDialogRef} role="alertdialog">
        <div className="panel-head">
          <div>
            <p className="eyebrow">{subjectLabel} payout</p>
            <h2 id="publish-payment-dialog-title">Publish Payment</h2>
          </div>
          <button aria-label="Close publish payment dialog" className="button secondary compact" disabled={reviewState.busy} onClick={closePublishDialog} type="button">Close</button>
        </div>
        <div className="confirmation-body">
          <p id="publish-payment-dialog-description">Publish {reviewSelectedRows.length} selected {subjectLabelLower} payout{reviewSelectedRows.length === 1 ? "" : "s"} for {publicationPeriodLabel}?</p>
          <p className="subtle">{audience === "workforce"
            ? "This freezes each selected DropX ID’s provider mapping, remapping and direct-pay allocation for the selected period, then publishes the payment in DropX One."
            : "This freezes each selected Helper payout and direct-pay allocation for the selected period, then publishes the payment in DropX One."}</p>
          <fieldset className="payout-dispute-window" disabled={reviewState.busy}>
            <legend>Dispute window</legend>
            <div aria-label="Dispute window presets" className="payout-dispute-window-presets" role="group">
              {PAYOUT_DISPUTE_HOUR_PRESETS.map((hours) => <button
                aria-pressed={disputeWindowHours === String(hours)}
                className={`button compact ${disputeWindowHours === String(hours) ? "" : "secondary"}`}
                key={hours} onClick={() => setDisputeWindowHours(String(hours))} type="button"
              >{hours} hours{hours === DEFAULT_PAYOUT_DISPUTE_HOURS ? " (default)" : ""}</button>)}
            </div>
            <label className="payout-dispute-window-custom" htmlFor="payout-dispute-hours">
              Custom hours
              <input aria-describedby="payout-dispute-window-help" id="payout-dispute-hours" inputMode="numeric" max={MAX_PAYOUT_DISPUTE_HOURS} min={1} onChange={(event) => setDisputeWindowHours(event.target.value)} required step={1} type="number" value={disputeWindowHours} />
            </label>
            <p className="subtle" id="payout-dispute-window-help">Starts when published. Applies to this batch. Enter 1–720 hours.</p>
          </fieldset>
          <div className="confirmation-checkbox-list">
            <label className="confirmation-checkbox">
              <input checked={sendWhatsAppNotification} disabled={reviewState.busy} onChange={(event) => setSendWhatsAppNotification(event.target.checked)} type="checkbox" />
              <span>Send WhatsApp Notification</span>
            </label>
          </div>
          <p className="subtle">{sendWhatsAppNotification
            ? "The configured WhatsApp payout notification will be queued after publication."
            : "The payment will be published without a WhatsApp notification. The saved App notification behavior and notification history remain unchanged."}</p>
          {reviewState.error ? <p className="payout-inline-message error" role="alert">{reviewState.error}</p> : null}
        </div>
        <div className="form-actions modal-actions confirmation-actions">
          <button className="button secondary" disabled={reviewState.busy} onClick={closePublishDialog} type="button">Cancel</button>
          <button className="button" disabled={reviewState.busy} onClick={sendNotification} type="button">{reviewState.busy ? "Publishing…" : "Publish Payment"}</button>
        </div>
      </section>
    </div> : null}
    {mappingDialog ? <div className="modal-backdrop confirmation-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeMappingLockDialog(); }} role="presentation">
      <section aria-describedby="mapping-lock-dialog-description" aria-labelledby="mapping-lock-dialog-title" aria-modal="true" className="modal-panel confirmation-dialog" ref={mappingDialogRef} role="alertdialog">
        <div className="panel-head">
          <div>
            <p className="eyebrow">Published payout mapping</p>
            <h2 id="mapping-lock-dialog-title">{mappingDialog.action === "unlock" ? "Unlock ID mapping" : "Relock and republish"}</h2>
          </div>
          <button aria-label="Close mapping lock dialog" className="button secondary compact" disabled={mappingState.busy} onClick={closeMappingLockDialog} type="button">Close</button>
        </div>
        <div className="panel-body">
          <p id="mapping-lock-dialog-description">{mappingDialog.action === "unlock"
            ? `Unlock ${mappingUnlockWorkforceIds.length} selected DropX ID${mappingUnlockWorkforceIds.length === 1 ? "" : "s"} only for ${publicationPeriodLabel}. You can then correct the provider ID mapping. The current DropX One payout stays visible as revising until relock.`
            : `Recalculate affected payouts and close the ${relockTargets.length} selected open mapping correction${relockTargets.length === 1 ? "" : "s"} for ${publicationPeriodLabel}. Other open corrections remain unlocked. This creates a silent payout revision in Dashboard and DropX One; it does not send another notification.`}</p>
          <div className="payout-inline-message">
            <strong>{mappingDialog.action === "unlock" ? "Selected IDs" : "Open corrections"}</strong>
            <p>{(mappingDialog.action === "unlock"
              ? mappingUnlockWorkforceIds.map((workforceId) => {
                const row = selectedRows.find((entry) => entry.reviewSubjectId === workforceId);
                return row?.dropxId || row?.name || workforceId;
              })
              : relockTargets.map((entry) => entry.dropxId || entry.name || entry.workforceId)
            ).slice(0, 8).join(", ")}{(mappingDialog.action === "unlock" ? mappingUnlockWorkforceIds.length : relockTargets.length) > 8 ? " and more" : ""}</p>
          </div>
          <label>
            <span>{mappingDialog.action === "unlock" ? "Reason for unlocking" : "What was corrected"}</span>
            <textarea
              aria-describedby="mapping-lock-explanation-help"
              className="field"
              disabled={mappingState.busy}
              maxLength={500}
              minLength={10}
              onChange={(event) => setMappingDialog((current) => current ? { ...current, explanation: event.target.value } : current)}
              placeholder={mappingDialog.action === "unlock" ? "Example: Provider ID was mapped to the wrong DropX ID." : "Example: Provider ID was reassigned to the correct DropX ID."}
              required
              rows={4}
              value={mappingDialog.explanation}
            />
          </label>
          <p className="subtle" id="mapping-lock-explanation-help">10–500 characters. This note is kept in the permanent payout audit history.</p>
          {mappingState.error ? <p className="payout-inline-message error" role="alert">{mappingState.error}</p> : null}
          <div className="form-actions">
            <button className="button secondary" disabled={mappingState.busy} onClick={closeMappingLockDialog} type="button">Cancel</button>
            <button className="button" disabled={mappingState.busy || mappingDialog.explanation.trim().length < 10} onClick={submitMappingLockChange} type="button">{mappingState.busy ? mappingDialog.action === "unlock" ? "Unlocking…" : "Relocking…" : mappingDialog.action === "unlock" ? "Unlock mapping" : "Relock & republish"}</button>
          </div>
        </div>
      </section>
    </div> : null}
    <div className="pagination payout-pagination">
      <label className="payout-page-size">Rows per page<select className="field" value={size} onChange={(event) => { setSize(event.target.value); setPage(1); }}>{["50","100","500","1000","all"].map((value) => <option value={value} key={value}>{value === "all" ? "All" : value}</option>)}</select></label>
      <span>Showing {filtered.length ? (safePage - 1) * pageSize + 1 : 0}–{Math.min(safePage * pageSize, filtered.length)} of {filtered.length}</span>
      <div><button className="button secondary compact" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)} type="button">Previous</button><span>Page {safePage} of {pages}</span><button className="button secondary compact" disabled={safePage >= pages} onClick={() => setPage(safePage + 1)} type="button">Next</button></div>
    </div>
  </>;
}
