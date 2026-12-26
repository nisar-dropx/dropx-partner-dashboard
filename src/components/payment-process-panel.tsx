"use client";

import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useFormState, useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import { financeQueue, queues, selectedForApproval, type Queue } from "@/lib/finance-queue";
import { approveSelectedPayments } from "@/app/payments/process/actions";
import styles from "./finance-queue.module.css";
import { AbsenceDetail } from "./finance-absence";
import QRCode from "qrcode";
import { paymentBankBalance } from "@/lib/payment-bank-balance";
import { bankResponseCsv } from "@/lib/bank-response-guidance";
import { PageHead } from "@/components/page-head";
import { FinancePaymentCheck, type FinanceReview } from "@/components/finance-payment-check";
import { StatusPill } from "@/components/status-pill";
import { formatDashboardDate, formatDashboardDateTime } from "@/lib/date-format";
import { formatApplyingMonth, formatWorkingDays } from "@/lib/pay-advance-worker-facts";

export type PaymentProcessBank = {
  id: string;
  bank_code: string;
  display_name: string;
  account_no: string;
};

export type PaymentProcessRequest = {
  review?: FinanceReview;
  odcd?: boolean;
  id: string;
  request_no: string;
  can_bank_export?: boolean;
  location_code: string;
  location_name: string | null;
  amount: number | null;
  amount_requested: number | null;
  bank_paid_amount?: number | null;
  payment_mode: string | null;
  payment_portal: string | null;
  payment_reference: string | null;
  bank_account_no: string | null;
  ifsc: string | null;
  account_holder_name: string | null;
  contact_no: string | null;
  email: string | null;
  request_remarks: string | null;
  payment_details: Array<{ id: string; label: string; value: string | null; file_name: string | null }>;
  payment_history: Array<{ id: string; action: string; actor: string; role: string; comments: string | null; created_at: string }>;
  status: string | null;
  approval_status: string | null;
  initial_approval_bypassed?: boolean;
  created_at: string;
  payment_head_name: string | null;
  advance_context?: {
    name: string;
    workerCode: string;
    applyingMonth: string;
    workingDays: number;
    monthlyCtc: number | null;
    monthlyGross: number | null;
  } | null;
};

function amountValue(request: PaymentProcessRequest) {
  const balance = paymentBankBalance(request);
  return balance.partial ? balance.remaining : balance.approved;
}

function rupees(value: number | null | undefined) {
  if (value == null) return "—";
  return `Rs ${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

function isAccountTransfer(request: PaymentProcessRequest) {
  return (request.payment_mode ?? "account_transfer") === "account_transfer";
}

function isBankExportable(request: PaymentProcessRequest) {
  return request.review?.approved === true && request.can_bank_export === true && isAccountTransfer(request) && paymentBankBalance(request).remaining > 0;
}

function paymentMethodLabel(request: PaymentProcessRequest) {
  if (request.payment_mode === "upi_payment") return "UPI Payment";
  if (request.payment_mode === "online_payment") return "Online Payment";
  return "Bank Transfer";
}

function locationLabel(request: PaymentProcessRequest) {
  return `${request.location_code}${request.location_name ? ` - ${request.location_name}` : ""}`;
}

function UpiPaymentQr({ request }: { request: PaymentProcessRequest }) {
  const [qrDataUrl, setQrDataUrl] = useState("");
  const upiId = request.payment_reference?.trim() ?? "";
  const amount = amountValue(request).toFixed(2);

  useEffect(() => {
    if (!upiId) return;
    const params = new URLSearchParams({ pa: upiId, am: amount, cu: "INR", tn: request.request_no });
    if (request.account_holder_name?.trim()) params.set("pn", request.account_holder_name.trim());
    QRCode.toDataURL(`upi://pay?${params.toString()}`, { errorCorrectionLevel: "M", margin: 2, width: 240 })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(""));
  }, [amount, request.account_holder_name, request.request_no, upiId]);

  if (!qrDataUrl) return null;
  return (
    <div style={{ alignItems: "center", background: "#fff", border: "1px solid var(--border)", borderRadius: 14, display: "flex", flexDirection: "column", gap: 8, padding: 14 }}>
      <strong>Scan to pay via UPI</strong>
      <img alt={`UPI QR for ${request.request_no}`} height={220} src={qrDataUrl} width={220} />
      <small className="subtle">{upiId} · Rs {Number(amount).toLocaleString("en-IN", { maximumFractionDigits: 0 })}</small>
    </div>
  );
}

function statusLabel(request: PaymentProcessRequest) {
  if (paymentBankBalance(request).partial) return "Partial Payment";
  const approvalStatus = String(request.approval_status ?? "").toUpperCase();
  const status = String(request.status ?? "").toUpperCase();
  if (approvalStatus === "PROCESSED" || status === "PROCESSED") return "Processed";
  if (approvalStatus === "PROCESSING" || status === "PROCESSING") return "Processing";
  return "Approved";
}

function statusKey(request: PaymentProcessRequest) {
  return statusLabel(request).toLowerCase();
}

function dateOnly(value: string) {
  return new Date(value).toISOString().slice(0, 10);
}

function displayDate(value: string) {
  return formatDashboardDate(value);
}

function fileTypeForBank(bank: PaymentProcessBank | undefined) {
  return bank?.bank_code === "FEDERAL_BANK" ? "fedone" : "";
}

type Props = {
  banks: PaymentProcessBank[];
  requests: PaymentProcessRequest[];
  awaitingDetails: PaymentProcessRequest[];
  canEdit: boolean;
  processAction: (
    previousState: ProcessActionState,
    formData: FormData
  ) => Promise<ProcessActionState>;
  today: string;
};

type BankResponseResultDetail = {
  column?: string;
  cell?: string;
  action?: string;
  ledger: string;
  message: string;
  outcome: string;
  referenceNo: string;
  rowNumber: number;
};

type BankResponseResultGroups = {
  alreadyRecorded: BankResponseResultDetail[];
  exceptions: BankResponseResultDetail[];
  reconciled: BankResponseResultDetail[];
  skipped: BankResponseResultDetail[];
};

type BankResponseImportResult = {
  cancelledRows?: number;
  error?: string;
  failedRows?: number;
  fileName: string;
  ledgerRows?: {
    helpers: number;
    paymentRequests: number;
    payroll: number;
    workforce: number;
  };
  matched?: number;
  ok: boolean;
  paidRows?: number;
  processedRows?: number;
  errorRows?: number;
  rejectedRows?: number;
  replayedFile?: boolean;
  replayedRows?: number;
  resultGroups?: BankResponseResultGroups;
  rowErrors?: Array<{
    message: string;
    referenceNo: string;
    rowNumber: number;
  }>;
  skipped?: number;
  unknownRows?: number;
};

const bankResponseGroupPresentation = {
  alreadyRecorded: {
    background: "#f8fafc", border: "#cbd5e1", color: "#475569",
    description: "Previously recorded bank results. No duplicate payment was created.", label: "Already recorded"
  },
  reconciled: {
    background: "#f0fdf4",
    border: "#86efac",
    color: "#166534",
    description: "Successfully finalized as Paid, Cancelled/Returned, or Failed.",
    label: "Updated"
  },
  exceptions: {
    background: "#fff1f2",
    border: "#fda4af",
    color: "#b91c1c",
    description: "Known payment references with mismatched or invalid response data.",
    label: "Needs attention"
  },
  skipped: {
    background: "#fffbeb",
    border: "#fcd34d",
    color: "#a16207",
    description: "No matching instruction was available to this login. Check the reference or Finance access.",
    label: "Unmatched / unavailable"
  }
} as const;

const BANK_RESPONSE_DETAIL_PAGE_SIZE = 20;

function bankResponseLedgerLabel(value: string) {
  if (value === "payment_requests") return "Payment request";
  if (value === "workforce") return "Workforce";
  if (value === "helpers") return "Helper";
  if (value === "people_payroll" || value === "payroll") return "People payroll";
  return "";
}

function BankResponseResultGroup({
  details,
  group
}: {
  details: BankResponseResultDetail[];
  group: keyof BankResponseResultGroups;
}) {
  const presentation = bankResponseGroupPresentation[group];
  const [expanded, setExpanded] = useState(false);
  const [visibleCount, setVisibleCount] = useState(BANK_RESPONSE_DETAIL_PAGE_SIZE);
  const visibleDetails = expanded ? details.slice(0, visibleCount) : [];
  return (
    <details
      onToggle={(event) => {
        const open = event.currentTarget.open;
        setExpanded(open);
        if (!open) setVisibleCount(BANK_RESPONSE_DETAIL_PAGE_SIZE);
      }}
      style={{
        background: presentation.background,
        border: `1px solid ${presentation.border}`,
        borderRadius: 9,
        color: presentation.color,
        padding: "8px 10px"
      }}
    >
      <summary style={{ cursor: "pointer", fontWeight: 700 }}>
        {presentation.label} ({details.length})
      </summary>
      {expanded ? (
        <div style={{ color: "#334155", marginTop: 8 }}>
          <p className="subtle" style={{ margin: 0 }}>{presentation.description}</p>
          {details.length ? (
            <>
              <div style={{ maxHeight: 320, overflow: "auto", marginTop: 8 }}>
                <table style={{ width: "100%", fontSize: 12 }}>
                  <thead><tr><th>Row / cell</th><th>Reference</th><th>Result / next action</th></tr></thead>
                  <tbody>{visibleDetails.map((detail, index) => <tr key={`${group}-${detail.rowNumber}-${index}`}>
                    <td style={{ verticalAlign: "top", whiteSpace: "nowrap" }}><strong>{detail.rowNumber}</strong>{detail.cell ? <div>{detail.cell}</div> : null}</td>
                    <td style={{ verticalAlign: "top" }}>{detail.referenceNo || "—"}<small style={{ display: "block" }}>{bankResponseLedgerLabel(detail.ledger)}</small></td>
                    <td><strong>{detail.outcome}</strong>{detail.column ? ` · ${detail.column}` : ""}
                      {group === "exceptions" || group === "skipped" ? <><div>{detail.message}</div><div style={{ marginTop: 4 }}>{detail.action}</div></> : null}
                    </td>
                  </tr>)}</tbody>
                </table>
              </div>
              {visibleCount < details.length ? (
                <button
                  className="button secondary compact"
                  onClick={() => setVisibleCount((current) => Math.min(current + BANK_RESPONSE_DETAIL_PAGE_SIZE, details.length))}
                  style={{ marginTop: 8 }}
                  type="button"
                >
                  Show next {Math.min(BANK_RESPONSE_DETAIL_PAGE_SIZE, details.length - visibleCount)} rows
                </button>
              ) : null}
              <p aria-live="polite" className="subtle" style={{ margin: "8px 0 0" }}>
                Showing {Math.min(visibleCount, details.length)} of {details.length} rows.
              </p>
            </>
          ) : <p className="subtle" style={{ margin: "8px 0 0" }}>No rows in this category.</p>}
        </div>
      ) : null}
    </details>
  );
}

type ProcessActionState = {
  ok: boolean;
  error: string;
  notice: string;
  requestId: string;
  resultKey: string;
};

const initialProcessActionState: ProcessActionState = {
  ok: false,
  error: "",
  notice: "",
  requestId: "",
  resultKey: ""
};

function ProcessActionButton({
  children,
  className,
  value
}: {
  children: string;
  className: string;
  value: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button className={`button compact ${className} ${pending ? "loading" : ""}`} disabled={pending} name="process_action" type="submit" value={value}>
      {pending ? <span className="button-spinner" aria-hidden="true" /> : null}
      <span>{pending ? "Saving" : children}</span>
    </button>
  );
}

export function PaymentProcessPanel({ banks, requests, awaitingDetails, canEdit, processAction, today }: Props) {
  const router = useRouter();
  const [processResult, processFormAction] = useFormState(processAction, initialProcessActionState);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bankDownloadError, setBankDownloadError] = useState("");
  const [bankDownloading, setBankDownloading] = useState(false);
  const bankDownloadLock = useRef(false);
  const [finalizeOpen, setFinalizeOpen] = useState(false);
  const [finalizeError, setFinalizeError] = useState("");
  const [finalizeProgress, setFinalizeProgress] = useState("");
  const [finalizePending, setFinalizePending] = useState(false);
  const [finalizeResults, setFinalizeResults] = useState<BankResponseImportResult[]>([]);
  const [finalizeInputKey, setFinalizeInputKey] = useState(0);
  const refreshAfterFinalize = useRef(false);
  const [processRequest, setProcessRequest] = useState<PaymentProcessRequest | null>(null);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [queue, setQueue] = useState<Queue>("mine");
  const [selection, setSelection] = useState<Record<string,string>>({});
  const [notes, setNotes] = useState<Record<string,string>>({});
  const [batchMessage, setBatchMessage] = useState("");
  const [approving, setApproving] = useState(false);
  const approvalLock = useRef(false);
  const bankQueue = queue === "ready" || queue === "processing";
  function clearSelections() {
    setSelection({});
    setSelectedIds([]);
    setBankDownloadError("");
    setBatchMessage("");
  }
  const [search, setSearch] = useState("");
  const [selectedBankId, setSelectedBankId] = useState("");
  const [fileType, setFileType] = useState("");
  const [hiddenProcessResultKey, setHiddenProcessResultKey] = useState("");
  const [processRemarks, setProcessRemarks] = useState("");
  const [rejectConfirmationOpen, setRejectConfirmationOpen] = useState(false);
  const [rejectValidationError, setRejectValidationError] = useState("");
  const finalizeResultAnnouncement = useMemo(() => {
    if (!finalizeResults.length) return "";
    const totals = finalizeResults.reduce((summary, result) => ({
      alreadyRecorded: summary.alreadyRecorded + (result.resultGroups?.alreadyRecorded.length ?? 0),
      exceptions: summary.exceptions + (result.resultGroups?.exceptions.length ?? 0),
      fileErrors: summary.fileErrors + (result.ok ? 0 : 1),
      reconciled: summary.reconciled + (result.resultGroups?.reconciled.length ?? 0),
      skipped: summary.skipped + (result.resultGroups?.skipped.length ?? 0)
    }), { alreadyRecorded: 0, exceptions: 0, fileErrors: 0, reconciled: 0, skipped: 0 });
    return `${finalizeResults.length} ${finalizeResults.length === 1 ? "file" : "files"} processed. ${totals.reconciled} updated, ${totals.alreadyRecorded} already recorded, ${totals.exceptions} need attention, ${totals.skipped} unmatched${totals.fileErrors ? `, ${totals.fileErrors} file ${totals.fileErrors === 1 ? "error" : "errors"}` : ""}.`;
  }, [finalizeResults]);

  useEffect(() => {
    if (!processResult.ok || !processResult.resultKey || processResult.resultKey === hiddenProcessResultKey) return;
    setRejectConfirmationOpen(false);
    setProcessRemarks("");
    setProcessRequest(null);
    router.refresh();
  }, [hiddenProcessResultKey, processResult, router]);

  function openProcessRequest(request: PaymentProcessRequest) {
    setHiddenProcessResultKey(processResult.resultKey);
    setProcessRemarks("");
    setRejectValidationError("");
    setRejectConfirmationOpen(false);
    setProcessRequest(request);
  }

  function closeFinalize() {
    if (finalizePending) return;
    setFinalizeOpen(false);
    setFinalizeError("");
    setFinalizeResults([]);
    setFinalizeInputKey((value) => value + 1);
    if (refreshAfterFinalize.current) {
      refreshAfterFinalize.current = false;
      router.refresh();
    }
  }

  async function uploadBankResponses(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFinalizeError("");
    setFinalizeResults([]);
    setFinalizePending(true);
    const form = new FormData(event.currentTarget);
    const files = form.getAll("bank_response_files").filter((value): value is File => value instanceof File && value.size > 0);
    try {
      if (!files.length || files.length > 20) throw new Error("Select 1–20 bank response files.");
      if (files.some(file => file.size > 10 * 1024 * 1024) || files.reduce((n,file) => n + file.size, 0) > 50 * 1024 * 1024) throw new Error("Use files up to 10 MB each, totalling 50 MB or less.");
      // Separate requests retain visible progress and avoid one long multi-file timeout.
      for (const [index, file] of files.entries()) {
        setFinalizeProgress(`Checking file ${index + 1} of ${files.length}: ${file.name}`);
        const body = new FormData();
        body.append("bank_response_files", file);
        // Keep the results mounted until the operator closes the window.
        refreshAfterFinalize.current = true;
        try {
          const response = await fetch("/api/payments/process/bank-response", { body, method: "POST" });
          const payload = await response.json().catch(() => null) as { error?: string; results?: BankResponseImportResult[] } | null;
          if (!response.ok || !payload?.results?.length) throw new Error(payload?.error || "The upload result could not be confirmed. Retry this file; already recorded rows are protected.");
          setFinalizeResults(current => [...current, ...payload.results!]);
        } catch (error) {
          setFinalizeResults(current => [...current, { fileName: file.name, ok: false, error: error instanceof Error ? error.message : "Unable to confirm this file. Retry the same file safely." }]);
        }
      }
    } catch (error) {
      setFinalizeError(error instanceof Error ? error.message : "Unable to import the selected bank response files.");
    } finally {
      setFinalizePending(false);
      setFinalizeProgress("");
    }
  }

  function downloadBankResults() {
    const rows = finalizeResults.flatMap(result => result.resultGroups
      ? Object.values(result.resultGroups).flat().map(row => ({ ...row, file: result.fileName }))
      : [{ file: result.fileName, ledger: "", rowNumber: 0, referenceNo: "", outcome: "File error", message: result.error ?? "Unable to read file.", action: "Check the file error and retry." }]);
    const url = URL.createObjectURL(new Blob([bankResponseCsv(rows)], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "bank-upload-results.csv"; anchor.click(); URL.revokeObjectURL(url);
  }

  function requestRejectConfirmation() {
    if (!processRemarks.trim()) {
      setRejectValidationError("Enter rejection remarks in the UTR / Error Remarks field before rejecting.");
      return;
    }
    setRejectValidationError("");
    setRejectConfirmationOpen(true);
  }

  const byQueue = useMemo(() => {
    const groups:Record<Queue,PaymentProcessRequest[]> = {
      mine:[],other:[],details:awaitingDetails,ready:[],processing:[],history:[]
    };
    for(const row of requests) groups[financeQueue(row,statusKey(row),canEdit)].push(row);
    return groups;
  },[requests,awaitingDetails,canEdit]);
  const filteredRequests = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return byQueue[queue].filter((request) => {
      const created = dateOnly(request.created_at);
      if (fromDate && created < fromDate) return false;
      if (toDate && created > toDate) return false;
      if (!needle) return true;
      const haystack = [
        request.request_no,
        request.location_code,
        request.location_name,
        request.payment_head_name,
        request.account_holder_name,
        request.payment_reference,
        request.review?.evidence?.code, request.review?.performer?.code, request.request_remarks
      ].filter(Boolean).join(" ").toLowerCase();
      return haystack.includes(needle);
    });
  }, [fromDate, byQueue, search, queue, toDate]);

  const selected = queue === "mine" ? selectedForApproval(filteredRequests,selection) : [];
  const missingEvidence = selected.some(r=>r.review?.alert && (notes[r.review.token] || "").trim().length < 8);
  async function approveSelection() {
    if(approvalLock.current || !selected.length || selected.length > 100 || missingEvidence) return;
    approvalLock.current=true;
    setApproving(true);
    setBatchMessage("");
    try {
      const error = await approveSelectedPayments(selected.map(r=>({
        id:r.id,token:r.review!.token,note:notes[r.review!.token] || ""
      })));
      setBatchMessage(error || (selected.length+" approved. No funds sent."));
      if(!error) { setSelection({}); setNotes({}); }
    } catch {
      setBatchMessage("Approval could not be confirmed. Refresh and check Ready to pay before retrying.");
    } finally {
      router.refresh();
      setApproving(false);
      approvalLock.current=false;
    }
  }

  const visibleIds = filteredRequests.filter(isBankExportable).map((request) => request.id);
  const visibleSelected = visibleIds.filter((id) => selectedIds.includes(id));
  const allVisibleSelected = visibleIds.length > 0 && visibleSelected.length === visibleIds.length;
  const totalAmount = filteredRequests.reduce((sum, request) => sum + amountValue(request), 0);
  const requestById = useMemo(() => new Map(requests.map((request) => [request.id, request])), [requests]);
  const selectedBankTransferIds = visibleSelected.filter((id) => {
    const request = requestById.get(id);
    return request ? isBankExportable(request) : false;
  });

  useEffect(() => {
    const eligible = selectedIds.filter((id) => {
      const row = requestById.get(id);
      return row && isBankExportable(row);
    });
    if (eligible.length !== selectedIds.length) {
      setSelectedIds(eligible);
      setBankDownloadError("The payment list changed. Unavailable selections were removed; review the selected requests before downloading.");
    }
  }, [requestById, selectedIds]);

  async function downloadBankFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (bankDownloadLock.current) return;
    bankDownloadLock.current = true;
    setBankDownloading(true);
    setBankDownloadError("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/payments/process/download", { method: "POST", body: form });
      if (!response.ok || !response.headers.get("content-type")?.includes("spreadsheetml")) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.error || "Bank download could not be completed. Refresh the page and try again.");
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = response.headers.get("content-disposition")?.match(/filename="?([^";]+)"?/)?.[1] || "bank-transfer.xlsx";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setSelectedIds([]);
      router.refresh();
    } catch (error) {
      setBankDownloadError(error instanceof Error ? error.message : "Bank download failed. Please refresh and retry.");
      router.refresh();
    } finally {
      bankDownloadLock.current = false;
      setBankDownloading(false);
    }
  }

  function toggleAllVisible(checked: boolean) {
    if (!checked) {
      setSelectedIds((current) => current.filter((id) => !visibleIds.includes(id)));
      return;
    }
    setSelectedIds((current) => Array.from(new Set([...current, ...visibleIds])));
  }

  function toggleOne(id: string) {
    setSelectedIds((current) => current.includes(id)
      ? current.filter((item) => item !== id)
      : [...current, id]);
  }

  function selectBank(bankId: string) {
    setSelectedBankId(bankId);
    setFileType(fileTypeForBank(banks.find((bank) => bank.id === bankId)));
  }

  return (
    <>
      <PageHead
        eyebrow="Payments"
        title="Payment Process"
        subtitle="Review payments before releasing funds."
        action={canEdit && bankQueue ? (
          <button className="button secondary" onClick={() => setFinalizeOpen(true)} type="button">
            Finalize
          </button>
        ) : undefined}
      />

      <nav aria-label="Payment queues" className={styles.tabs}>
        {(Object.keys(queues) as Queue[]).map(key => (
          <button key={key} type="button" disabled={approving || bankDownloading}

            aria-pressed={queue===key} onClick={() => { clearSelections(); setQueue(key); }}>
            {queues[key]}
          </button>
        ))}
      </nav>
      <section className={styles.sheet}>
        <div className="panel-head" style={{flexWrap:"wrap",gap:12}}>
          <div>
            <h2>{queues[queue]}</h2>
            <small className="subtle">{filteredRequests.length} of {byQueue[queue].length} · {rupees(totalAmount)}</small>
          </div>
          <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
            <label>Search
              <input
                className="field"
                onChange={(event) => { clearSelections(); setSearch(event.target.value); }}
                placeholder="Request no, station, payee…"
                type="search"
                value={search}
              />
            </label>
            <label>From
              <input className="field" onChange={(event) => { clearSelections(); setFromDate(event.target.value); }} type="date" value={fromDate} />
            </label>
            <label>To
              <input className="field" onChange={(event) => { clearSelections(); setToDate(event.target.value); }} type="date" value={toDate} />
            </label>
          </div>
        </div>
        {queue === "mine" && <div className="panel-head" style={{gap:12,flexWrap:"wrap"}}>
          <div style={{flex:"1 1 280px"}}>
            <span>Select each payment after checking the beneficiary, amount and work evidence.</span>
            <div className="subtle">Approval records your review. Bank release is separate.</div>
            {missingEvidence && <small role="alert">Explain the extra volume on each flagged request in at least 8 characters.</small>}
            {batchMessage && <p role="status">{batchMessage}</p>}
          </div>
          {canEdit && <button type="button" className="button" onClick={approveSelection}
            disabled={approving || !selected.length || missingEvidence || selected.length>100}>
            {approving ? "Approving…" : "Approve selected ("+selected.length+") · "+rupees(selected.reduce((a,r)=>a+amountValue(r),0))}
          </button>}
        </div>}
        {canEdit && bankQueue ? <form onSubmit={downloadBankFile} className="panel-body">
          {bankDownloadError ? <p role="alert" className="message error">{bankDownloadError}</p> : null}
          <input name="request_ids" type="hidden" value={selectedBankTransferIds.join(",")} />
          <div
            className="form-grid"
            style={{ alignItems: "end", gridTemplateColumns: "minmax(240px, 1.2fr) minmax(190px, 1fr) minmax(170px, 0.8fr) minmax(190px, auto)" }}
          >
            <label>Bank
              <select className="field" name="bank_id" onChange={(event) => selectBank(event.target.value)} required value={selectedBankId}>
                <option value="">Select bank</option>
                {banks.map((bank) => (
                  <option key={bank.id} value={bank.id}>{bank.display_name} | {bank.account_no}</option>
                ))}
              </select>
            </label>
            <label>File type
              <select className="field" disabled={!selectedBankId || !fileType} name="file_type" onChange={(event) => setFileType(event.target.value)} required value={fileType}>
                <option value="">{selectedBankId ? "No file type configured" : "Select file type"}</option>
                <option value="fedone">Federal Bank - FedOne</option>
              </select>
            </label>
            <label>Value date
              <input className="field" name="value_date" type="date" defaultValue={today} required />
            </label>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, justifySelf: "end" }}>
              <button className="button" disabled={bankDownloading || !selectedBankId || !fileType || !selectedBankTransferIds.length} type="submit">
                {bankDownloading ? "Preparing bank file…" : "Download bank file"}
              </button>
            </div>
          </div>
        </form> : null}
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {queue==="mine" && <th>Check</th>}
                {bankQueue && <th>
                  <input
                    aria-label="Select all visible payment requests"
                    checked={allVisibleSelected}
                    disabled={!canEdit}
                    onChange={(event) => toggleAllVisible(event.target.checked)}
                    type="checkbox"
                  />
                </th>}
                <th>Request</th>

                <th>Payment &amp; reason</th>
                <th>Beneficiary</th>
                <th>Amount</th>
                <th>Status</th>

                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredRequests.length ? filteredRequests.map((request) => (
                <tr key={request.id}>
                  {queue==="mine" && <td><input type="checkbox" aria-label={"Review and select "+request.request_no}
                    disabled={approving || (!selection[request.id] && selected.length>=100)}
                    checked={selection[request.id]===request.review!.token}
                    onChange={e=>setSelection({...selection,[request.id]:e.target.checked ? request.review!.token : ""})}/></td>}
                  {bankQueue && <td>
                    <input
                      aria-label={`Select payment request ${request.request_no}`}
                      checked={selectedIds.includes(request.id)}
                      disabled={!canEdit || !isBankExportable(request)}
                      onChange={() => toggleOne(request.id)}
                      title={isBankExportable(request) ? "Select payment request" : "Only approved bank transfers with an unpaid balance can be selected"}
                      type="checkbox"
                    />
                  </td>}
                  <td><strong>{request.request_no}</strong><div><small>{request.location_code} · {displayDate(request.created_at)}</small></div>{request.initial_approval_bypassed ? <div><span className="status-pill" title="Final approval completed without an earlier initial approval. Informational only.">Initial approval bypassed</span></div> : null}</td>

                  <td style={{minWidth:160,maxWidth:320,whiteSpace:"normal"}}>
                    <strong>{request.payment_head_name ?? "—"}</strong>
                    <div>{request.review?.reason?.replaceAll("_"," ") || request.request_remarks}</div>
                    {request.review?.workDay && <small>{request.review.workDay}</small>}
                    {canEdit && (request.odcd || request.review?.evidence) &&
                      <AbsenceDetail id={request.id} station={request.location_code}
                        label={request.review?.evidence ? request.review.evidence.name+" · "+request.review.evidence.code : "View ODCD assignment"}/>}
                    {request.review?.performer && <small>Performed by {request.review.performer.name} · {request.review.performer.code}</small>}
                    {request.advance_context && <small>{request.advance_context.name} · {request.advance_context.workerCode}</small>}
                    {request.review?.alert && <div style={{color:"#92400e"}}>{request.review.alert}
                      {queue==="mine" && <input className="field" aria-label={"Volume evidence "+request.request_no}
                        placeholder="How was extra volume verified?" maxLength={500} value={notes[request.review.token]||""}
                        onChange={e=>setNotes({...notes,[request.review!.token]:e.target.value})}/>}</div>}
                  </td>
                  <td style={{whiteSpace:"normal",minWidth:150}}>
                    {request.account_holder_name || paymentMethodLabel(request)}
                    <div className="subtle">{isAccountTransfer(request) ?
                      (request.bank_account_no ? "•••• "+request.bank_account_no.slice(-4)+" · "+(request.ifsc||"") : "Awaiting bank details") :
                      request.payment_reference || request.payment_portal}</div>
                    {request.review?.teamLeadMatch && <strong style={{display:"block",color:"#92400e",background:"#fff4d6",padding:"3px 6px",borderRadius:5}}>Team Lead account match</strong>}
                  </td>
                  <td><strong>₹{amountValue(request).toLocaleString("en-IN", { maximumFractionDigits: 2 })}</strong>
                      {paymentBankBalance(request).partial ? <small className="subtle" style={{ display: "block" }}>
                        Remaining · {rupees(paymentBankBalance(request).paid)} paid of {rupees(paymentBankBalance(request).approved)}
                      </small> : null}
                    </td>
                  <td style={{whiteSpace:"normal",maxWidth:240}}>
                    {queue==="details" ? "Requester to submit details" :
                     request.review?.block ? <small style={{color:"#991b1b"}}>{request.review.block}</small> :
                     queue==="other" && !request.review ? "Review unavailable" :
                     queue==="other" && statusKey(request)!=="partial payment" ? "Another reviewer required" :
                     queue==="mine" ? <small>For approval</small> : queue==="ready" ? "Finance approved" : <StatusPill status={statusLabel(request)} />}
                  </td>

                  <td>
                    {canEdit && queue!=="details" ? (
                      <button disabled={approving} className="button secondary compact" onClick={() => openProcessRequest(request)} type="button">
                          {request.review?.approved || statusKey(request) === "processed" ? "Action" : "Review"}
                      </button>
                    ) : "View only"}
                  </td>
                </tr>
              )) : (
                <tr><td className="empty-cell" colSpan={bankQueue || queue==="mine" ? 7 : 6}>{search || fromDate || toDate ? "No matching payments." : queue==="mine" ? "No payments need your approval." : "No payments in this queue."}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {finalizeOpen ? (
        <div className="modal-backdrop">
          <section aria-label="Finalize payment requests" className="modal-panel">
            <div className="panel-head">
              <div>
                <h2>Finalize</h2>
                <p className="subtle">Upload the bank enquiry file to record the actual credited amount. Smaller credits leave a Partial Payment balance for the next bank file.</p>
              </div>
              <button className="modal-close" disabled={finalizePending} onClick={closeFinalize} type="button">x</button>
            </div>
            <form className="panel-body" encType="multipart/form-data" onSubmit={uploadBankResponses}>
              <label>Bank response files
                <input
                  accept=".xlsx,.xls"
                  className="field"
                  disabled={finalizePending}
                  key={finalizeInputKey}
                  multiple
                  name="bank_response_files"
                  required
                  type="file"
                />
              </label>
              <p className="subtle" style={{ margin: 0 }}>
                Select up to 20 Federal Bank enquiry files. Re-uploading the same result will not duplicate a payment.
              </p>
              {finalizeError ? <div className="form-error" role="alert">{finalizeError}</div> : null}
              <div aria-live="polite" role="status">{finalizeProgress || finalizeResultAnnouncement}</div>
              {finalizeResults.length ? <button className="button secondary compact" onClick={downloadBankResults} type="button">Download row results</button> : null}
              {finalizeResults.length ? (
                <div style={{ display: "grid", gap: 8 }}>
                  {finalizeResults.map((result, index) => (
                    <div
                      key={`${result.fileName}-${index}`}
                      style={{
                        background: result.ok ? "#ffffff" : "#fff1f2",
                        border: `1px solid ${result.ok ? "#dbe3ef" : "#fecdd3"}`,
                        borderRadius: 10,
                        padding: 10
                      }}
                    >
                      <strong>{result.fileName}</strong>
                      {result.ok ? (
                        <>
                          {result.replayedFile ? (
                            <p className="subtle" style={{ color: "#a16207", margin: "4px 0 0" }}>
                              Already recorded. No duplicate payment was created.
                            </p>
                          ) : null}
                          <div style={{ display: "grid", gap: 6, marginTop: 8 }}>
                            {(["exceptions", "skipped", "reconciled", "alreadyRecorded"] as const).map(group => result.resultGroups?.[group]?.length ? <BankResponseResultGroup key={group} details={result.resultGroups[group]} group={group} /> : null)}
                          </div>
                        </>
                      ) : (
                        <div role="alert" style={{ color: "#b91c1c", marginTop: 6 }}>
                          <strong>File error</strong>
                          <p style={{ margin: "4px 0 0", whiteSpace: "pre-wrap" }}>{result.error || "Import failed."}</p>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : null}
              <div className="form-actions modal-actions">
                <button className="button secondary" disabled={finalizePending} onClick={closeFinalize} type="button">Close</button>
                <button className={`button ${finalizePending ? "loading" : ""}`} disabled={finalizePending} type="submit">
                  {finalizePending ? <span className="button-spinner" aria-hidden="true" /> : null}
                  <span>{finalizePending ? "Importing files" : "Finalize selected files"}</span>
                </button>
              </div>
            </form>
          </section>
        </div>
      ) : null}

      {processRequest ? (
        <div className="modal-backdrop">
          <section aria-label="Update payment processing status" className="modal-panel">
            <div className="panel-head">
              <div>
                <h2>Process payment</h2>
                <div className="payment-modal-reference">
                  <span>{processRequest.request_no}</span>
                  <strong className="payment-location-highlight">{locationLabel(processRequest)}</strong>
                </div>
              </div>
              <button className="modal-close" onClick={() => setProcessRequest(null)} type="button">x</button>
            </div>
            <form action={processFormAction} className="panel-body" id="payment-process-action-form">
              <input name="request_id" type="hidden" value={processRequest.id} />
              {processRequest.advance_context ? (
                <div className="form-grid two" style={{ marginBottom: 16 }}>
                  <label>Person
                    <input className="field" readOnly value={processRequest.advance_context.name} />
                  </label>
                  <label>Employee ID
                    <input className="field" readOnly value={processRequest.advance_context.workerCode} />
                  </label>
                  <label>Applying month
                    <input className="field" readOnly value={formatApplyingMonth(processRequest.advance_context.applyingMonth)} />
                  </label>
                  <label>Working days this month
                    <input className="field" readOnly value={formatWorkingDays(processRequest.advance_context.workingDays)} />
                  </label>
                  <label>Monthly CTC
                    <input className="field" readOnly value={rupees(processRequest.advance_context.monthlyCtc)} />
                  </label>
                  <label>Monthly gross
                    <input className="field" readOnly value={rupees(processRequest.advance_context.monthlyGross)} />
                  </label>
                </div>
              ) : null}
              {rejectConfirmationOpen ? <input name="process_action" type="hidden" value="rejected" /> : null}
              {statusKey(processRequest) === "processed" ? (
                <div className="modal-inline-message warn">
                  <strong>Return processed payment</strong>
                  <span>Use this only when the payment is completed but the requester must submit the original invoice or corrected documents.</span>
                </div>
              ) : null}
              <div className="form-grid two">
                <label>Payment Head
                  <input className="field" readOnly value={processRequest.payment_head_name ?? "-"} />
                </label>
                <label>Amount
                  <input className="field" readOnly value={`Rs ${amountValue(processRequest).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`} />
                </label>
                <label>Payment Method
                  <input className="field" readOnly value={paymentMethodLabel(processRequest)} />
                </label>
                <label>Status
                  <input className="field" readOnly value={statusLabel(processRequest)} />
                </label>
              </div>
              <div style={{ marginTop: 16 }}>
                <div className={processRequest.payment_mode === "upi_payment" ? "form-grid two" : undefined} style={{ alignItems: "stretch" }}>
                  <div className="form-grid two" style={{ alignContent: "start" }}>
                    {isAccountTransfer(processRequest) ? (
                      <>
                        <label>Bank Account No<input className="field" readOnly value={processRequest.bank_account_no ?? "-"} /></label>
                        <label>IFSC<input className="field" readOnly value={processRequest.ifsc ?? "-"} /></label>
                        <label>Account Holder Name<input className="field" readOnly value={processRequest.account_holder_name ?? "-"} /></label>
                      </>
                    ) : null}
                    {processRequest.payment_mode === "upi_payment" ? (
                      <>
                        <label>UPI ID<input className="field" readOnly value={processRequest.payment_reference ?? "-"} /></label>
                        <label>Account Holder Name<input className="field" readOnly value={processRequest.account_holder_name ?? "-"} /></label>
                      </>
                    ) : null}
                    {processRequest.payment_mode === "online_payment" ? (
                      <>
                        <label>Payment Portal<input className="field" readOnly value={processRequest.payment_portal ?? "-"} /></label>
                        <label>Payment Reference<input className="field" readOnly value={processRequest.payment_reference ?? "-"} /></label>
                        <label>Account Holder Name<input className="field" readOnly value={processRequest.account_holder_name ?? "-"} /></label>
                      </>
                    ) : null}
                    <label>Contact No<input className="field" readOnly value={processRequest.contact_no ?? "-"} /></label>
                    <label>Email<input className="field" readOnly value={processRequest.email ?? "-"} /></label>
                    <label style={{ gridColumn: "1 / -1" }}>Request Remarks<textarea className="field" readOnly value={processRequest.request_remarks ?? "-"} /></label>
                  </div>
                  {processRequest.payment_mode === "upi_payment" ? <UpiPaymentQr request={processRequest} /> : null}
                </div>
                {processRequest.payment_details.length ? (
                  <div className="table-wrap" style={{ marginTop: 16 }}>
                    <table>
                      <tbody>
                        {processRequest.payment_details.map((detail) => (
                          <tr key={detail.id}>
                            <th>{detail.label}</th>
                            <td>{detail.file_name ? <a href={`/api/payments/requests/attachment?answer_id=${encodeURIComponent(detail.id)}`} rel="noreferrer" target="_blank">{detail.file_name}</a> : detail.value || "-"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
                {processRequest.payment_history.length ? (
                  <>
                    <div className="section-divider" />
                    <h3>Request history</h3>
                    <div className="table-wrap">
                      <table>
                        <thead><tr><th>Action</th><th>Action by</th><th>Role</th><th>Remarks</th><th>Date</th></tr></thead>
                        <tbody>
                          {processRequest.payment_history.map((entry) => (
                            <tr key={entry.id}>
                              <td><StatusPill status={entry.action} /></td>
                              <td>{entry.actor}</td>
                              <td>{entry.role}</td>
                              <td>{entry.comments || "-"}</td>
                              <td>{formatDashboardDateTime(entry.created_at)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                ) : null}
              </div>
              <div className="section-divider" />
              {(processRequest.odcd || processRequest.review?.evidence) && <AbsenceDetail id={processRequest.id} station={processRequest.location_code} label={processRequest.review?.evidence?.name || "View ODCD assignment"}/>}
              {statusKey(processRequest) !== "processed" && <FinancePaymentCheck review={processRequest.review}/>}
              <label className="payment-process-remarks-row">
                <span>UTR / Error Remarks</span>
                <input
                  className="field"
                  name="process_remarks"
                  onChange={(event) => {
                    setProcessRemarks(event.target.value);
                    if (event.target.value.trim()) setRejectValidationError("");
                  }}
                  placeholder={statusKey(processRequest) === "processed" ? "Reason for return" : "Enter UTR No or error remarks"}
                  value={processRemarks}
                />
              </label>
              {rejectValidationError ? (
                <div className="modal-inline-message error" role="alert" style={{ marginTop: 10 }}>
                  <strong>Rejection remarks required</strong>
                  <span>{rejectValidationError}</span>
                </div>
              ) : null}
              {processResult.requestId === processRequest.id &&
              processResult.resultKey !== hiddenProcessResultKey &&
              processResult.error ? (
                <div className="modal-inline-message error" role="alert" style={{ marginTop: 10 }}>
                  <strong>Payment process not finalized</strong>
                  <span>{processResult.error}</span>
                </div>
              ) : null}
              {paymentBankBalance(processRequest).partial ? <p className="subtle">Finalize the remaining bank credit through the bank response upload.</p> : null}
              <div className="form-actions modal-actions">
                <button className="button secondary" onClick={() => setProcessRequest(null)} type="button">Cancel</button>
                {processRequest.review?.canApprove && !processRequest.review.approved && !processRequest.review.block &&
                  <ProcessActionButton className="payment-approve-button" value="finance_approve">Approve for payment</ProcessActionButton>}
                {processRequest.review?.approved && statusKey(processRequest) !== "processing" && statusKey(processRequest) !== "processed" && !paymentBankBalance(processRequest).partial ? (
                  <ProcessActionButton className="secondary" value="processing">Processing</ProcessActionButton>
                ) : null}
                {processRequest.review?.approved && statusKey(processRequest) !== "processed" && !paymentBankBalance(processRequest).partial ? (
                  <ProcessActionButton className="payment-approve-button" value="processed">Processed</ProcessActionButton>
                ) : null}
                <ProcessActionButton className="payment-return-button" value="returned">
                  {statusKey(processRequest) === "processed" ? "Return processed" : "Return"}
                </ProcessActionButton>
                {statusKey(processRequest) !== "processed" ? (
                  <button
                    className="button compact payment-reject-button"
                    onClick={requestRejectConfirmation}
                    type="button"
                  >
                    Reject
                  </button>
                ) : null}
              </div>
            </form>
          </section>
        </div>
      ) : null}

      {processRequest && rejectConfirmationOpen ? (
        <div
          className="modal-backdrop confirmation-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setRejectConfirmationOpen(false);
          }}
        >
          <section aria-modal="true" className="modal-panel confirmation-dialog" role="alertdialog">
            <div className="panel-head">
              <div>
                <h2>Reject payment request?</h2>
                <p className="subtle">This is a final rejection by the payment processor.</p>
              </div>
            </div>
            <div className="confirmation-body">
              <p>
                Reject <strong>{processRequest.request_no}</strong>? The rejection and remarks will be recorded in request history.
              </p>
              <div className="modal-inline-message warn">
                <strong>Rejection remarks</strong>
                <span>{processRemarks}</span>
              </div>
            </div>
            <div className="form-actions modal-actions confirmation-actions">
              <button className="button secondary" onClick={() => setRejectConfirmationOpen(false)} type="button">
                Cancel
              </button>
              <button
                className="button payment-reject-button"
                form="payment-process-action-form"
                type="submit"
              >
                Confirm reject
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
